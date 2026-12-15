import { Deferred, Effect, Equal } from "effect";

import { EmptyTrace } from "./empty-trace.js";
import type { Counterexample, TraceStep } from "./schema.js";
import { TraceDivergence } from "./trace-divergence.js";
import { UnmappedAction } from "./unmapped-action.js";

export interface TraceDriver<A, E = never, R = never> {
  readonly actions: ReadonlyMap<
    string,
    (step: TraceStep) => Effect.Effect<void, E, R>
  >;
  readonly observe: Effect.Effect<A, E, R>;
  readonly project: (step: TraceStep) => A;
}

export const replayTrace = Effect.fn("replayTrace")(function* replayTrace<
  A,
  E,
  R,
>(trace: Counterexample["trace"], driver: TraceDriver<A, E, R>) {
  if (trace.length === 0) {
    return yield* new EmptyTrace();
  }

  return yield* Effect.forEach(
    trace,
    (step, index) =>
      Effect.gen(function* replayStep() {
        if (index > 0) {
          const dispatch =
            step.action === undefined
              ? undefined
              : driver.actions.get(step.action);

          if (!dispatch) {
            return yield* new UnmappedAction({
              action: step.action,
              index: step.index,
            });
          }

          yield* dispatch(step);
        }

        const actual = yield* driver.observe;
        const expected = driver.project(step);

        if (!Equal.equals(actual, expected)) {
          return yield* new TraceDivergence({
            actual,
            expected,
            index: step.index,
          });
        }

        return yield* Effect.void;
      }),
    { discard: true }
  );
});

export const makeBarrier = Effect.fnUntraced(function* makeBarrier() {
  const arrived = yield* Deferred.make<boolean>();
  const released = yield* Deferred.make<boolean>();

  return {
    arrive: Deferred.succeed(arrived, true).pipe(
      Effect.andThen(Deferred.await(released)),
      Effect.asVoid
    ),
    awaitArrival: Deferred.await(arrived).pipe(Effect.asVoid),
    release: Deferred.succeed(released, true).pipe(Effect.asVoid),
  };
});
