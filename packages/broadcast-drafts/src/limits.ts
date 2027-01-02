import { Effect, Fiber } from "effect";

export const bounded = Effect.fnUntraced(function* bounded<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  ms = 5000
) {
  const task = yield* Effect.forkDetach(effect, {
    startImmediately: true,
    uninterruptible: false,
  });

  return yield* Fiber.join(task).pipe(
    Effect.onInterrupt(() =>
      Fiber.interrupt(task).pipe(Effect.forkDetach, Effect.asVoid)
    ),
    Effect.timeoutOrElse({
      duration: ms,
      orElse: () => Effect.die(new Error("Draft operation timed out")),
    })
  );
});
