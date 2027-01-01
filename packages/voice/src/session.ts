import { watchActor } from "@rat-stack/capability/actor-watch";
import { createEffectActor, sendAndAwait } from "@xstate/effect";
import { Deferred, Effect, Exit, Option, Schema, Semaphore } from "effect";

import { admit } from "./admission.js";
import { Turn } from "./contracts.js";
import type { Call, ReplyErrorType, Status, VoiceConfig } from "./contracts.js";
import { CallRefused, ReplyRefused } from "./errors.js";
import { numbers } from "./lip-kit.js";
import { openLipSender } from "./lip-sender.js";
import { callMachine, Playout } from "./machine.js";
import { AvatarSink, RecallProvider, VoiceTransport } from "./ports.js";
import { replyGate } from "./reply-gate.js";
import {
  openRecall,
  normalizeUtteranceForPrewarm,
} from "./speculative-recall.js";
import { VoiceTiming } from "./timing.js";

const closed = () => new ReplyRefused({ reason: "closed" });

const validTurn = Schema.is(Turn);

const startMachine = Effect.gen(function* startMachine() {
  const actor = yield* createEffectActor(callMachine);
  yield* watchActor("voiceCall", actor);

  return actor;
});

export const openCall = Effect.fn("Voice.openCall")(function* openCall(
  request: typeof Call.Type,
  options: typeof VoiceConfig.Type
) {
  const { call, config, verified } = yield* admit(request, options);
  const transport = yield* VoiceTransport;
  const avatar = yield* AvatarSink;

  const timing = Option.getOrUndefined(
    yield* Effect.serviceOption(VoiceTiming)
  );

  const gate = replyGate(
    transport,
    avatar,
    config,
    call.connection,
    verified,
    timing
  );

  const sender = verified
    ? yield* openLipSender(
        {
          to: call.connection,
          allowed: gate.connected,
          send: (packet, signal, line) =>
            avatar.lips(Number(line), packet, signal),
        },
        { capacity: Math.max(numbers.queue, 2 * config.maxPendingBatches) }
      )
    : undefined;

  const actor = yield* startMachine.pipe(
    Effect.provideService(Playout, { run: (id) => gate.run(id, sender) })
  );

  const stopped = yield* Deferred.make<boolean, CallRefused>();
  const greetingDone = yield* Deferred.make<boolean>();
  let prior = actor.getSnapshot().value;

  const changes = actor.subscribe(({ value, context }) => {
    if (prior === value) {
      return;
    }

    if (prior === "greeting" && value === "listening") {
      Deferred.doneUnsafe(greetingDone, Effect.succeed(true));
    }

    prior = value;

    if (value === "closed") {
      Deferred.doneUnsafe(stopped, Effect.succeed(true));
    }

    if (value === "listening" || value === "prepared") {
      try {
        gate.state(
          context.replyId,
          value === "prepared" ? "thinking" : "listening"
        );
      } catch {
        Deferred.doneUnsafe(
          stopped,
          Effect.fail(new CallRefused({ reason: "avatar" }))
        );
        actor.send({ type: "CLOSE" });
      }
    }
  });

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      changes.unsubscribe();
    })
  );

  const position = () => {
    const { context, value, status: state } = actor.getSnapshot();

    return {
      phase: state === "active" ? value : ("closed" as const),
      replyId: context.replyId,
    };
  };

  const status = (): typeof Status.Type => {
    const { phase, replyId } = position();

    return {
      phase,
      replyId,
      verified: phase !== "closed" && gate.connected() && verified,
    };
  };

  const recall = yield* openRecall(yield* RecallProvider, config, () => {
    const { phase } = position();

    if (phase === "closed" || !gate.connected()) {
      return "disconnected";
    }

    if (!verified) {
      return "unverified";
    }

    return phase === "listening" || phase === "prepared"
      ? "allowed"
      : "inactive";
  });

  const serial = yield* Semaphore.make(1);

  const transition = <A, E>(work: Effect.Effect<A, E>) =>
    serial.withPermit(Effect.uninterruptible(work));

  const dispatch = (event: Parameters<typeof actor.send>[0]) =>
    sendAndAwait(actor, event).pipe(Effect.mapError(closed), Effect.asVoid);

  const startGreeting = Effect.fn("Voice.startGreeting")(
    function* startGreeting() {
      if (!gate.connected()) {
        return yield* closed();
      }

      if (position().phase !== "waiting") {
        return yield* new ReplyRefused({ reason: "out-of-order" });
      }

      yield* gate.open(1);
      yield* dispatch({ type: "OPEN" });

      return 1;
    },
    transition
  );

  const prepare = Effect.fn("Voice.prepare")(function* prepare(
    turn: typeof Turn.Type
  ) {
    const { phase, replyId: last } = status();

    if (phase === "closed" || !gate.connected()) {
      return yield* closed();
    }

    if (phase !== "listening") {
      return yield* new ReplyRefused({ reason: "out-of-order" });
    }

    if (!validTurn(turn) || !normalizeUtteranceForPrewarm(turn.text)) {
      return yield* new ReplyRefused({ reason: "invalid" });
    }

    const replyId = last + 1;
    yield* gate.open(replyId, turn);
    yield* dispatch({ type: "PREPARE", replyId });

    return replyId;
  }, transition);

  const commit = Effect.fn("Voice.commit")(function* commit(
    replyId: number,
    confirmed: typeof Turn.Type
  ) {
    const state = status();

    if (state.phase !== "prepared" || state.replyId !== replyId) {
      return yield* new ReplyRefused({ reason: "stale" });
    }

    yield* recall.reset();

    if (
      !gate.connected() ||
      !validTurn(confirmed) ||
      !gate.matches(replyId, confirmed)
    ) {
      yield* gate.cancel(replyId, false);
      yield* dispatch({ type: "CUT", replyId });

      return yield* new ReplyRefused({ reason: "mismatch" });
    }

    return yield* dispatch({ type: "COMMIT", replyId });
  }, transition);

  const cut = Effect.fnUntraced(function* cut(replyId: number) {
    const state = position();

    if (
      state.replyId !== replyId ||
      (state.phase !== "prepared" && state.phase !== "speaking")
    ) {
      return;
    }

    const cleanup = yield* Effect.exit(gate.cancel(replyId, true));
    yield* recall.reset();
    yield* dispatch({ type: "CUT", replyId });
    yield* cleanup;
  }, transition);

  const interrupt = Effect.fn("Voice.interrupt")(function* interrupt(
    replyId: number
  ) {
    const cleanup = yield* Effect.exit(gate.cancel(replyId, true));
    yield* cut(replyId);
    yield* cleanup;
  }, Effect.uninterruptible);

  const fail = Effect.fn("Voice.fail")(function* fail(
    replyId: number,
    reason: "model" | "synthesis" = "synthesis",
    errorType: typeof ReplyErrorType.Type = "Unknown"
  ) {
    const cleanup = yield* Effect.exit(gate.fail(replyId, reason, errorType));

    if (Exit.isSuccess(cleanup) && !cleanup.value) {
      return false;
    }

    yield* recall.reset();
    const { phase } = position();

    if (phase === "prepared" || phase === "speaking" || phase === "greeting") {
      yield* dispatch({ type: "FAILED", replyId });
    }

    return yield* cleanup;
  }, transition);

  const clear = Effect.suspend(() =>
    gate.cancel(actor.getSnapshot().context.replyId, false)
  );

  const end = transition(
    Effect.gen(function* end() {
      const cleanup = yield* Effect.exit(clear);
      yield* recall.reset();

      if (position().phase !== "closed") {
        yield* dispatch({ type: "CLOSE" });
      }

      yield* cleanup;
    })
  );

  const close = Effect.fn("Voice.close")(function* close() {
    changes.unsubscribe();
    sender?.close();
    Deferred.doneUnsafe(stopped, Effect.succeed(true));
    const cleanup = yield* Effect.exit(clear);
    yield* end;
    yield* cleanup;
  }, Effect.uninterruptible);

  yield* Effect.addFinalizer(() => Effect.orDie(close()));
  yield* Deferred.await(stopped).pipe(
    Effect.catch(() => Effect.orDie(close())),
    Effect.forkScoped
  );

  return {
    status,
    prepare,
    commit,
    interrupt,
    close,
    startGreeting,
    greetingDone: Effect.asVoid(Deferred.await(greetingDone)),
    skipGreeting: () => transition(dispatch({ type: "SKIP" })),
    lastOutcome: gate.lastOutcome,
    stopped: Effect.asVoid(Deferred.await(stopped)),
    fail,
    push: gate.push,
    finish: gate.finish,
    prewarm: (turn: typeof Turn.Type) =>
      validTurn(turn) ? transition(recall.prewarm(turn)) : Effect.void,
    recall: recall.take,
    recallResult: recall.result,
    profiles: { tts: config.tts, stt: config.stt },
  };
});

export type VoiceSession = Effect.Success<ReturnType<typeof openCall>>;
