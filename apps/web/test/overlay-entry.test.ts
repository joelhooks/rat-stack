import { expect, it } from "@effect/vitest";
import { Deferred, Effect } from "effect";

import { awaitPageHydration } from "../src/client/overlay-hydration.js";
import { withPageDevTools } from "../src/dev/client/entry.js";

it.effect(
  "waits for adoption before mounting and removes the overlay when scoped hydration ends",
  () =>
    Effect.scoped(
      Effect.gen(function* delayedAdoption() {
        const root = document.createElement("div");
        root.id = "delayed-reader";
        document.body.append(root);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            root.remove();
          })
        );

        const started = yield* Deferred.make();
        const release = yield* Deferred.make();
        const overlayMounted = yield* Deferred.make<boolean>();

        yield* Effect.scoped(
          Effect.gen(function* mountedPage() {
            yield* Effect.acquireRelease(
              Effect.sync(() => {
                const observer = new MutationObserver(() => {
                  if (document.querySelector("#rat-inspector") !== null) {
                    Deferred.doneUnsafe(
                      overlayMounted,
                      Effect.succeed(root.dataset.hydrated === "true")
                    );
                  }
                });

                observer.observe(document.body, { childList: true });

                return observer;
              }),
              (observer) =>
                Effect.sync(() => {
                  observer.disconnect();
                })
            );

            const hydration = Effect.gen(function* adoptPage() {
              yield* Deferred.succeed(started, null);
              yield* Deferred.await(release);
              root.dataset.hydrated = "true";

              return yield* Effect.never;
            });

            yield* Effect.forkScoped(withPageDevTools(hydration, root.id));
            yield* Deferred.await(started);
            yield* Effect.yieldNow;
            expect(document.querySelector("#rat-inspector")).toBeNull();
            yield* Deferred.succeed(release, null);
            expect(yield* Deferred.await(overlayMounted)).toBe(true);
            expect(yield* awaitPageHydration(document, root.id)).toBe(true);
          })
        );

        expect(document.querySelector("#rat-inspector")).toBeNull();
      })
    )
);
