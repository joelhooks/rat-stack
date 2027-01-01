import { expect, it } from "@effect/vitest";
import { makeBarrier } from "@rat-stack/spec";
import { Effect, Exit, Fiber, FiberSet, Option, Result } from "effect";
import { TestClock } from "effect/testing";

import { CallRefused } from "../src/errors.js";
import type { ReplyRefused } from "../src/errors.js";
import type { VoiceSession } from "../src/session.js";
import { batch, listen, turn } from "./fixture.js";
import { readPacket } from "./lip-packet.js";

const start = Effect.fnUntraced(function* start(session: VoiceSession) {
  const id = yield* session.prepare(turn);
  yield* session.push(id, { ...batch(1), expressions: ["laugh", "sigh"] });
  yield* session.push(id, batch(2));
  yield* session.commit(id, turn);

  return id;
});

for (const sink of ["clearAudio", "clearAvatar"]) {
  for (const action of ["interrupt", "close"]) {
    it.effect(
      `${action} still clears both sinks and transitions when ${sink} throws`,
      () =>
        Effect.gen(function* cleanup() {
          const barrier = yield* makeBarrier();
          const fault = new Error(sink);
          let ready = 0;

          const { session, studio } = yield* listen({
            beforePlay: () => {
              ready += 1;

              return ready === 2
                ? Effect.uninterruptible(barrier.arrive)
                : Effect.void;
            },
            onOutput: (event) => {
              if (event === sink) {
                throw fault;
              }
            },
          });

          yield* Effect.addFinalizer(() => barrier.release);
          const id = yield* start(session);
          yield* barrier.awaitArrival;

          const exit = yield* Effect.exit(
            action === "close" ? session.close() : session.interrupt(id)
          );

          expect(Exit.findDefect(exit)).toEqual(Result.succeed(fault));
          expect(studio.cleared).toEqual([id]);
          expect(studio.dropped).toEqual([id]);

          if (action === "close") {
            expect(session.status().phase).toBe("closed");
            expect(yield* Effect.flip(session.prepare(turn))).toMatchObject({
              reason: "closed",
            });
          } else {
            expect(session.status().phase).toBe("listening");
            expect(yield* session.prepare(turn)).toBe(id + 1);
          }

          yield* barrier.release;
          yield* TestClock.adjust(1);
          expect(studio.frames).toHaveLength(1);
        })
    );
  }
}

it.effect(
  "fail completes the transition when the avatar clear throws before first sound",
  () =>
    Effect.gen(function* failed() {
      const fault = new Error("Channel closed");

      const { session, studio } = yield* listen({
        beforePlay: () => Effect.never,
        onOutput: (event) => {
          if (event === "clearAvatar") {
            throw fault;
          }
        },
      });

      const id = yield* start(session);
      yield* TestClock.adjust(1);
      expect(studio.lips.length).toBeGreaterThan(0);
      expect(studio.frames).toEqual([]);
      expect(session.status().phase).toBe("speaking");
      const exit = yield* Effect.exit(session.fail(id, "model"));
      expect(Exit.findDefect(exit)).toEqual(Result.succeed(fault));
      expect(session.status().phase).toBe("listening");
      expect(Option.getOrThrow(session.lastOutcome())).toEqual({
        replyId: id,
        outcome: "failed",
        reason: "model",
        errorType: "Unknown",
        playedMs: 0,
      });
      expect(yield* session.prepare(turn)).toBe(id + 1);
    })
);

it.effect("scope exit revokes both sinks even if audio cleanup fails", () =>
  Effect.gen(function* teardown() {
    const events: string[] = [];
    const fault = new Error("source closed");

    const exit = yield* Effect.exit(
      Effect.scoped(
        Effect.gen(function* call() {
          const { session } = yield* listen({
            onOutput: (event) => {
              events.push(event);

              if (event === "clearAudio") {
                throw fault;
              }
            },
          });

          yield* start(session);
          yield* TestClock.adjust(1);
        })
      )
    );

    expect(Exit.findDefect(exit)).toEqual(Result.succeed(fault));
    expect(events.slice(-2)).toEqual(["clearAudio", "clearAvatar"]);
  })
);

for (const [trigger, action] of [
  ["speaking", "interrupt"],
  ["play", "interrupt"],
  ["laugh", "interrupt"],
  ["play", "close"],
] as const) {
  it.effect(`${action} inside ${trigger} stops the rest of the batch`, () =>
    Effect.gen(function* reenter() {
      const run = yield* FiberSet.makeRuntime();
      const pending: Fiber.Fiber<void, ReplyRefused>[] = [];
      const events: string[] = [];

      const { session } = yield* listen({
        onOutput: (event, id) => {
          events.push(event);

          if (event === trigger) {
            pending.push(
              run(action === "close" ? session.close() : session.interrupt(id))
            );
          }
        },
      });

      yield* start(session);
      yield* TestClock.adjust(1);
      yield* Fiber.joinAll(pending);
      const order = ["speaking", "play", "laugh", "sigh"];
      expect(events).toEqual([
        "listening",
        "thinking",
        ...order.slice(0, order.indexOf(trigger) + 1),
        "clearAudio",
        "clearAvatar",
        ...(action === "interrupt" ? ["barge_in", "listening"] : []),
      ]);
      expect(session.status().phase).toBe(
        action === "close" ? "closed" : "listening"
      );
    })
  );
}

it.effect(
  "an interrupt inside a lip send revokes audio waiting for capacity",
  () =>
    Effect.gen(function* interruptSend() {
      const run = yield* FiberSet.makeRuntime();
      const pending: Fiber.Fiber<void, ReplyRefused>[] = [];

      const { session, studio } = yield* listen({
        beforePlay: () => Effect.never,
        onOutput: (event, id) => {
          if (event === "lips") {
            pending.push(run(session.interrupt(id)));
          }
        },
      });

      const id = yield* start(session);
      yield* TestClock.adjust(1);
      yield* Fiber.joinAll(pending);
      expect(studio.frames).toEqual([]);
      expect(studio.lips.map(({ packet }) => readPacket(packet))).toMatchObject(
        [{ line: String(id), n: 1 }]
      );
      expect(studio.dropped).toEqual([id]);
      expect(session.status().phase).toBe("listening");
    })
);

it.effect("an interrupt inside ready prevents the old batch from playing", () =>
  Effect.gen(function* revoke() {
    const run = yield* FiberSet.makeRuntime();
    const pending: Fiber.Fiber<void, ReplyRefused>[] = [];
    let ready = 0;

    const { session, studio } = yield* listen({
      beforePlay: (id) =>
        Effect.sync(() => {
          ready += 1;

          if (ready === 2) {
            pending.push(run(session.interrupt(id)));
          }
        }),
    });

    const id = yield* start(session);
    yield* TestClock.adjust(1);
    yield* Fiber.joinAll(pending);
    expect(studio.frames.map(({ audio }) => audio[0])).toEqual([1]);
    expect(studio.affects.map(({ packet }) => packet.kind)).toEqual([
      "listening",
      "thinking",
      "speaking",
      "laugh",
      "sigh",
      "barge_in",
      "listening",
    ]);
    expect(studio.cleared).toEqual([id]);
    expect(studio.dropped).toEqual([id]);
    expect(session.status().phase).toBe("listening");
  })
);

it.effect("a failed ready clears both sinks and closes the call", () =>
  Effect.gen(function* fail() {
    let ready = 0;

    const { session, studio } = yield* listen({
      beforePlay: () => {
        ready += 1;

        return ready === 2
          ? Effect.fail(new CallRefused({ reason: "disconnected" }))
          : Effect.void;
      },
    });

    const id = yield* start(session);
    yield* TestClock.adjust(1);
    expect(studio.frames.map(({ audio }) => audio[0])).toEqual([1]);
    expect(studio.cleared).toEqual([id]);
    expect(studio.dropped).toEqual([id]);
    expect(session.status().phase).toBe("closed");
    expect(session.lastOutcome()).toEqual(
      Option.some({
        replyId: id,
        outcome: "failed",
        errorType: "CallRefused",
        playedMs: 20,
      })
    );
  })
);

it.effect(
  "an interrupt racing commit wins in either order without output",
  () =>
    Effect.gen(function* race() {
      for (const commitFirst of [true, false]) {
        const { session, studio } = yield* listen();
        const id = yield* session.prepare(turn);
        yield* session.push(id, batch(1));
        const commit = Effect.exit(session.commit(id, turn));
        const cut = Effect.exit(session.interrupt(id));

        const results = yield* Effect.all(
          commitFirst ? [commit, cut] : [cut, commit],
          { concurrency: "unbounded" }
        );

        expect(results.some(Exit.hasDies)).toBe(false);
        yield* TestClock.adjust(1);
        expect(studio.frames).toEqual([]);
        expect(studio.lips).toEqual([]);
        expect(studio.affects.map(({ packet }) => packet.kind)).toEqual([
          "listening",
          "thinking",
          "listening",
        ]);
        expect(session.status().phase).toBe("listening");
      }
    })
);
