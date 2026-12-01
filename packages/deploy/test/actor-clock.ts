import { expect, vi } from "@effect/vitest";
import { Effect, Fiber, Scheduler } from "effect";
import { TestClock } from "effect/testing";

export const runOnActorClock = <A, E, R>(
  work: Effect.Effect<A, E, R>,
  advanceMs: number
) =>
  Effect.gen(function* driveActorTimers() {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        vi.useFakeTimers({
          now: 0,
          toFake: ["Date", "setTimeout", "clearTimeout"],
        });
      }),
      () =>
        Effect.sync(() => {
          vi.useRealTimers();
        })
    );

    const fiber = yield* Effect.forkScoped(work);
    yield* Effect.promise(() => vi.advanceTimersByTimeAsync(advanceMs));
    expect(
      fiber.pollUnsafe(),
      "actor did not settle within the virtual window"
    ).toBeDefined();

    return yield* Fiber.join(fiber);
  }).pipe(
    Effect.scoped,
    Effect.provideService(
      Scheduler.Scheduler,
      new Scheduler.MixedScheduler("sync")
    ),
    TestClock.withLive
  );
