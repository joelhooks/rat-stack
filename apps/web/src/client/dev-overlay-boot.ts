import { Cause, Effect, Fiber, Option } from "effect";

import { moduleLoadFailed } from "../module-load.js";

const loadOverlay = Effect.tryPromise({
  catch: moduleLoadFailed("devtools-overlay"),
  try: () => import("#devtools-overlay"),
}).pipe(
  Effect.tapCause((cause) =>
    Cause.hasInterruptsOnly(cause)
      ? Effect.void
      : Effect.logWarning("Rat overlay load failed", cause)
  ),
  Effect.option
);

const launch = <A, E>(effect: Effect.Effect<A, E>) => {
  const fiber = Effect.runFork(effect);

  if (import.meta.env.DEV) {
    const dispose = () => {
      window.removeEventListener("pagehide", onPageHide);
      Effect.runFork(Fiber.interrupt(fiber));
    };

    const onPageHide = (event: PageTransitionEvent) => {
      if (!event.persisted) {
        dispose();
      }
    };

    window.addEventListener("pagehide", onPageHide);
    import.meta.hot?.dispose(dispose);
  }
};

export const bootEffectUiPage = <A, E>(
  hydration: Effect.Effect<A, E>,
  rootId: string
) => {
  launch(
    import.meta.env.DEV
      ? loadOverlay.pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => hydration,
              onSome: ({ withPageDevTools }) =>
                withPageDevTools(hydration, rootId),
            })
          )
        )
      : hydration
  );
};

export const bootDevOverlay = () => {
  if (!import.meta.env.DEV) {
    return;
  }

  launch(
    loadOverlay.pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.void,
          onSome: ({ mountDevOverlay }) => mountDevOverlay,
        })
      )
    )
  );
};
