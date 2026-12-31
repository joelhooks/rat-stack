import { expect, it } from "@effect/vitest";
import { makeBarrier } from "@rat-stack/spec";
import { Deferred, Effect, Exit, Option, Predicate, Tracer } from "effect";
import { TestClock } from "effect/testing";

import { batch, listen, turn } from "./fixture.js";

it.effect(
  "scope exit joins outstanding memory work and clears unfinished playout",
  () =>
    Effect.gen(function* teardown() {
      const stopped = yield* Deferred.make<boolean>();

      const first = yield* Effect.scoped(
        Effect.gen(function* read() {
          const { session, studio } = yield* listen({
            beforeLookup: Effect.never.pipe(
              Effect.ensuring(Deferred.succeed(stopped, true))
            ),
          });

          yield* session.prewarm(turn);
          yield* TestClock.adjust(21);

          return studio;
        })
      );

      expect(first.queries).toHaveLength(1);
      expect(yield* Deferred.isDone(stopped)).toBe(true);

      const second = yield* Effect.scoped(
        Effect.gen(function* speak() {
          const { session, studio } = yield* listen();
          const id = yield* session.prepare(turn);
          yield* session.push(id, batch(1));
          yield* session.commit(id, turn);
          yield* TestClock.adjust(1);

          return studio;
        })
      );

      expect(second.frames).toHaveLength(1);
      expect(second.cleared).toEqual([1]);
      expect(second.dropped).toEqual([1]);
      expect(second.affects.map(({ packet }) => packet.kind)).toEqual([
        "listening",
        "thinking",
        "speaking",
        "laugh",
      ]);
    })
);

it.effect("a late drain cannot complete a newer generation", () =>
  Effect.gen(function* drain() {
    const barrier = yield* makeBarrier();

    const { session, studio } = yield* listen({
      beforeDrained: (id) =>
        id === 1 ? Effect.uninterruptible(barrier.arrive) : Effect.void,
    });

    const first = yield* session.prepare(turn);
    yield* session.push(first, batch(1));
    yield* session.finish(first);
    yield* session.commit(first, turn);
    yield* barrier.awaitArrival;
    yield* session.interrupt(first);
    const next = yield* session.prepare(turn);
    yield* session.commit(next, turn);
    yield* barrier.release;
    yield* TestClock.adjust(1);
    expect(session.status()).toMatchObject({
      phase: "speaking",
      replyId: next,
    });
    yield* session.push(next, batch(2));
    yield* session.finish(next);
    yield* TestClock.adjust(1);
    expect(studio.frames.map(({ replyId }) => replyId)).toEqual([first, next]);
    expect(session.status().phase).toBe("listening");
  })
);

it.effect(
  "links background work to its request and keeps caller data out of span attributes",
  () =>
    Effect.gen(function* tracing() {
      const spans: Tracer.NativeSpan[] = [];

      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);

          return span;
        },
      });

      const run = Effect.gen(function* run() {
        const { session } = yield* listen({ notes: ["private-note"] });
        yield* session.prewarm(turn);
        yield* TestClock.adjust(21);
        const id = yield* session.prepare(turn);
        yield* Effect.flip(session.commit(id, { ...turn, text: "Different" }));
      });

      yield* run.pipe(Effect.withTracer(tracer));
      const parent = spans.find(({ name }) => name === "Voice.prewarm");
      const child = spans.find(({ name }) => name === "Voice.prefetch");
      expect(child?.parent).toEqual(Option.none());
      expect(child?.links.map(({ span }) => span.spanId)).toEqual([
        parent?.spanId,
      ]);
      const commits = spans.filter(({ name }) => name === "Voice.commit");
      expect(
        commits.map(
          ({ status }) =>
            Predicate.isTagged(status, "Ended") && Exit.isFailure(status.exit)
        )
      ).toEqual([true]);

      const attributes = JSON.stringify(
        spans.map(({ attributes: values }) => [...values])
      );

      expect(attributes).not.toContain(turn.text);
      expect(attributes).not.toContain("private-note");
      expect(attributes).not.toContain("caller_a");
    })
);
