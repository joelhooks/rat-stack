import { DevTools } from "@effect/ui-devtools";
import { Cause, Context, Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";

import { awaitPageHydration } from "../../client/overlay-hydration.js";
import { RatInspector } from "./component.js";

import "../features/overlay/overlay.css";

const devTools = DevTools.layer({ position: "BottomLeft", webMcp: false });

const logFailure = (cause: Cause.Cause<never>) =>
  Cause.hasInterruptsOnly(cause)
    ? Effect.interrupt
    : Effect.logWarning("Rat overlay failed", cause);

const mountOverlay = Effect.gen(function* mountOverlay() {
  if (document.querySelector("#rat-inspector") !== null) {
    return yield* Effect.void;
  }

  const container = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const host = document.createElement("div");

      host.id = "rat-inspector";
      document.body.append(host);

      return host;
    }),
    (host) =>
      Effect.sync(() => {
        host.remove();
      })
  );

  return yield* Layer.launch(
    BrowserHost.mount(RatInspector, {}, container, { head: false })
  );
}).pipe(Effect.scoped, Effect.catchCause(logFailure));

const devToolsContext = Layer.build(devTools).pipe(
  Effect.catchCause((cause) => Effect.as(logFailure(cause), Context.empty()))
);

export const withPageDevTools = Effect.fnUntraced(
  function* withPageDevTools<A, E>(
    hydration: Effect.Effect<A, E>,
    rootId: string
  ) {
    const context = yield* devToolsContext;

    yield* awaitPageHydration(document, rootId).pipe(
      Effect.andThen(mountOverlay),
      Effect.forkScoped
    );

    return yield* hydration.pipe(Effect.provide(context));
  },
  (_) => Effect.scoped(_)
);

export const mountDevOverlay = devToolsContext.pipe(
  Effect.flatMap((context) => mountOverlay.pipe(Effect.provide(context))),
  Effect.scoped
);

export const installOverlay = () => Effect.runFork(mountDevOverlay);
