import { Clock, Effect, Exit, References } from "effect";

export const privateSpan =
  (name: "LoopRunner.process" | "Loops.replayPage") =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.makeSpan(name).pipe(
        Effect.provideService(References.TracerSpanAnnotations, {})
      ),
      (span) => effect.pipe(Effect.withParentSpan(span)),
      (span, exit) =>
        Effect.gen(function* endSpan() {
          const timing = yield* References.TracerTimingEnabled;
          const end = timing ? yield* Clock.currentTimeNanos : 0n;
          span.end(
            end,
            Exit.isSuccess(exit)
              ? Exit.void
              : Exit.fail("Loop operation failed")
          );
        })
    );
