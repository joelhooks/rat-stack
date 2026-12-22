import { sendAndAwait } from "@xstate/effect";
import type { Option } from "effect";
import { Deferred, Effect, Layer, Stream } from "effect";
import { TestClock } from "effect/testing";

import { DecisionStore, DecisionTransport, viewOf } from "../src/index.js";
import type {
  DecisionRecord,
  DecisionStoreUnavailable,
  Submission,
  SubmitFailure,
  SubmitReceipt,
  UndoFailure,
  UndoReceipt,
  UndoRequest,
} from "../src/index.js";
import { startDecision } from "../src/machine.js";
import type { DecisionEvent, DecisionMachineInput } from "../src/machine.js";

interface Call<Request, Reply, Failure> {
  readonly reply: Deferred.Deferred<Reply, Failure>;
  readonly request: Request;
}

const scriptedPort = <Request, Reply, Failure>() => {
  const calls: Call<Request, Reply, Failure>[] = [];

  return {
    call: Effect.fnUntraced(function* call(request: Request) {
      const reply = yield* Deferred.make<Reply, Failure>();
      calls.push({ reply, request });

      return yield* Deferred.await(reply);
    }),
    calls,
    settle: Effect.fnUntraced(function* settle(
      outcome: Effect.Effect<Reply, Failure>
    ) {
      const newest = calls.at(-1);

      if (newest !== undefined) {
        yield* Deferred.complete(newest.reply, outcome);
      }
    }),
  };
};

export const openScriptedHost = Effect.fnUntraced(function* openScriptedHost(
  input: typeof DecisionMachineInput.Type
) {
  const sentKeys: string[] = [];

  const submits = scriptedPort<
    typeof Submission.Type,
    typeof SubmitReceipt.Type,
    typeof SubmitFailure.Type
  >();

  const undos = scriptedPort<
    typeof UndoRequest.Type,
    typeof UndoReceipt.Type,
    typeof UndoFailure.Type
  >();

  const reads = scriptedPort<
    string,
    Option.Option<typeof DecisionRecord.Type>,
    DecisionStoreUnavailable
  >();

  const ports = Layer.mergeAll(
    Layer.succeed(DecisionTransport, {
      submit: Effect.fn("ScriptedHost.submit")(function* submit(
        submission: typeof Submission.Type
      ) {
        sentKeys.push(submission.key);

        return yield* submits.call(submission);
      }),
      undo: Effect.fn("ScriptedHost.undo")(function* undo(
        request: typeof UndoRequest.Type
      ) {
        sentKeys.push(request.key);

        return yield* undos.call(request);
      }),
    }),
    Layer.succeed(DecisionStore, {
      changes: () => Stream.empty,
      read: Effect.fn("ScriptedHost.read")((id: string) => reads.call(id)),
    })
  );

  const actor = yield* startDecision(input).pipe(Effect.provide(ports));
  const quiesce = TestClock.adjust(0);
  yield* quiesce;

  return {
    advance: (ms: number) => TestClock.adjust(ms),
    context: () => actor.getSnapshot().context,
    reads: {
      ...reads,
      settle: (outcome: Parameters<typeof reads.settle>[0]) =>
        Effect.andThen(reads.settle(outcome), quiesce),
    },
    send: Effect.fnUntraced(function* sendEvent(
      event: typeof DecisionEvent.Type
    ) {
      yield* sendAndAwait(actor, event).pipe(Effect.orDie);
      yield* quiesce;
    }),
    sentKeys,
    submits: {
      ...submits,
      settle: (outcome: Parameters<typeof submits.settle>[0]) =>
        Effect.andThen(submits.settle(outcome), quiesce),
    },
    undos: {
      ...undos,
      settle: (outcome: Parameters<typeof undos.settle>[0]) =>
        Effect.andThen(undos.settle(outcome), quiesce),
    },
    view: () => viewOf(actor.getSnapshot()),
  };
});
