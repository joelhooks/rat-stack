import { Clock, Effect, Exit } from "effect";

export const privateSpan =
  (name: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.gen(function* traced() {
      const span = yield* Effect.makeSpan(name);

      return yield* effect.pipe(
        Effect.withParentSpan(span),
        Effect.onExit((exit) =>
          Effect.gen(function* end() {
            span.end(
              yield* Clock.currentTimeNanos,
              Exit.isSuccess(exit) ? Exit.void : Exit.fail("refused")
            );
          })
        )
      );
    });
