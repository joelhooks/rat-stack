import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { replayTrace, SpecChecker, spockLayer } from "@rat-stack/spec";
import type { Counterexample, TraceDriver, TraceStep } from "@rat-stack/spec";
import { Effect, FileSystem, Layer, Option } from "effect";
import { TestClock } from "effect/testing";

import { Caller } from "../src/contracts.js";
import type { ReplyRefused } from "../src/errors.js";
import { batch, call, listen, turn } from "./fixture.js";

const check = Effect.fnUntraced(function* check(model: string) {
  const fs = yield* FileSystem.FileSystem;

  const spec = yield* fs.readFileString(
    `${import.meta.dirname}/../spec/Voice.spock`
  );

  return yield* SpecChecker.use((checker) =>
    checker.check({ spec, model, module: "Voice", budget: "20 seconds" })
  );
});

const replay = Effect.fnUntraced(function* replay(
  trace: Counterexample["trace"]
) {
  const verified = trace[0]?.state.verified === "true";

  const { session, studio } = yield* listen(
    { notes: ["saved"] },
    verified ? call : { ...call, caller: Caller.cases.Guest.make({}) }
  );

  const observe = Effect.gen(function* observe() {
    return {
      reply: session.status().replyId,
      sent:
        studio.frames.length > 0 ||
        studio.lips.length > 0 ||
        studio.affects.some(
          ({ packet }) => packet.kind === "speaking" || packet.kind === "laugh"
        ),
      looked: studio.queries.length > 0,
      cached: Option.isSome(yield* session.recall(turn)),
    };
  });

  const driver: TraceDriver<Effect.Success<typeof observe>, ReplyRefused> = {
    actions: new Map<
      string,
      (step: TraceStep) => Effect.Effect<void, ReplyRefused>
    >([
      ["State::prepare", () => Effect.asVoid(session.prepare(turn))],
      [
        "State::enqueue",
        () => session.push(session.status().replyId, batch(1)),
      ],
      ["State::commit", () => session.commit(session.status().replyId, turn)],
      ["State::interrupt", () => session.interrupt(session.status().replyId)],
      ["State::publish", () => TestClock.adjust(100)],
      [
        "State::recall",
        ({ state }) => {
          studio.setAvailable(state.failed !== "true");

          return session
            .prewarm(turn)
            .pipe(Effect.andThen(TestClock.adjust(30)));
        },
      ],
    ]),
    observe,
    project: ({ state }) => ({
      reply: Number(state.reply),
      sent: state.stale === "true" || state.early === "true",
      looked: state.looked_up === "true",
      cached: state.cached === "true",
    }),
  };

  const divergence = yield* Effect.flip(replayTrace(trace, driver));
  expect(divergence).toMatchObject({ index: trace.length - 1 });
  expect(yield* observe).toMatchObject({
    sent: false,
    cached: false,
    looked: verified && trace.at(-1)?.action === "State::recall",
  });
});

const violations = [
  ["LatePublish", "State::no_stale_media"],
  ["EarlyPublish", "State::authorization_first"],
  ["CacheFailure", "State::cache_only_success"],
  ["ReadAsGuest", "State::private_recall"],
] as const;

it.layer(Layer.merge(NodeServices.layer, spockLayer), {
  excludeTestServices: true,
})("Voice protocol", (test) => {
  test.effect("exhausts the two-reply model including delayed sends", () =>
    Effect.gen(function* bounded() {
      expect(yield* check("safe")).toMatchObject({
        kind: "checked",
        distinct: 76,
      });
    })
  );

  for (const [model, violated] of violations) {
    test.effect(
      `the actor rejects the ${model} counterexample at its first unsafe step`,
      () =>
        Effect.gen(function* mutant() {
          const outcome = yield* check(model);
          expect(outcome).toMatchObject({ kind: "counterexample", violated });

          if (outcome.kind === "counterexample") {
            yield* replay(outcome.trace).pipe(
              Effect.provide(TestClock.layer())
            );
          }
        })
    );
  }
});
