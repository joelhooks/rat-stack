import { Cause, Effect, Schema, Stream, Option } from "effect";
import { HtmlHydrate } from "effect/ui/html";

import { AllStarsPage } from "./component.js";
import {
  Message,
  initial,
  AllStarsHandoff,
  allStarsHandoffId,
  allStarsRootId,
} from "./model.js";

const decodeHistory = Schema.decodeUnknownOption(
  Schema.Struct({ community: Schema.Array(Schema.String) })
);

const decodeHandoff = Schema.decodeEffect(
  Schema.fromJsonString(AllStarsHandoff)
);

export const hydrateAllStars = (page: Document) =>
  Effect.suspend(() => {
    const container = page.querySelector<HTMLDivElement>(`#${allStarsRootId}`);
    const payload = page.querySelector(`#${allStarsHandoffId}`);

    if (container === null || payload === null) {
      return Effect.void;
    }

    return decodeHandoff(payload.textContent ?? "").pipe(
      Effect.flatMap(({ props, state }) =>
        Effect.gen(function* adoptAllStars() {
          const root = yield* HtmlHydrate.hydrateEffect(
            AllStarsPage,
            props,
            container,
            state
          );

          yield* root.adopted;
          container.dataset.hydrated = "true";

          const browser = page.defaultView;

          if (browser === null) {
            return yield* Effect.never;
          }

          const restore = () => {
            const id =
              new URLSearchParams(`id=${browser.location.hash.slice(1)}`).get(
                "id"
              ) ?? "";

            const history = decodeHistory(browser.history.state).pipe(
              Option.map((entry) => entry.community)
            );

            root.send(
              Message.Restore({
                id: id.length === 0 ? initial(props).selectedNodeId : id,
                history: Option.getOrElse(history, () => []),
              })
            );
          };

          restore();
          yield* Stream.fromEventListener(browser, "popstate").pipe(
            Stream.runForEach(() => Effect.sync(restore)),
            Effect.forkScoped
          );

          return yield* Stream.fromEventListener<KeyboardEvent>(
            container,
            "keydown"
          ).pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => {
                if (event.key === "Escape") {
                  root.send(Message.Escape());
                }
              })
            )
          );
        })
      )
    );
  }).pipe(
    Effect.scoped,
    Effect.tapCause((cause) => {
      if (Cause.hasInterruptsOnly(cause)) {
        return Effect.void;
      }

      if (Cause.hasFails(cause)) {
        return Effect.logError("All Stars hydration failed: invalid handoff");
      }

      return Effect.logError("All Stars hydration failed", cause);
    }),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.void
    )
  );
