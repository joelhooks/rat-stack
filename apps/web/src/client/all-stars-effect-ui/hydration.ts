import { Cause, Effect, Option, Schema, Stream } from "effect";
import { HtmlHydrate } from "effect/ui/html";

import { AllStarsPage } from "./component.js";
import {
  AllStarsHandoff,
  Message,
  allStarsHandoffId,
  allStarsRootId,
} from "./model.js";
import type { Props } from "./model.js";

const decodeHandoff = Schema.decodeEffect(
  Schema.fromJsonString(AllStarsHandoff)
);

class InvalidFragment extends Schema.TaggedError<
  InvalidFragment,
  { readonly brand: unique symbol }
>()("InvalidFragment", { hash: Schema.String }) {}

const decodeFragment = (hash: string) =>
  Effect.try({
    catch: () => new InvalidFragment({ hash }),
    try: () => decodeURIComponent(hash.slice(1)),
  }).pipe(Effect.option);

const topicQuery = (id: string, community: Props["community"]) => {
  if (!id.startsWith("topic:") || !Object.hasOwn(community.nodes, id)) {
    return Option.none<string>();
  }

  const node = community.nodes[id];

  return node?.kind === "topic" ? Option.some(node.label) : Option.none();
};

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

          const syncHash = (clearNonTopic: boolean) =>
            decodeFragment(browser.location.hash).pipe(
              Effect.flatMap((fragment) =>
                Effect.sync(() => {
                  if (Option.isNone(fragment)) {
                    return;
                  }

                  const id = fragment.value;
                  const topic = topicQuery(id, props.community);

                  if (Option.isSome(topic)) {
                    root.send(Message.Search({ query: topic.value }));
                  } else if (
                    clearNonTopic &&
                    (id.length === 0 || id.startsWith("profile:"))
                  ) {
                    root.send(Message.Search({ query: "" }));
                  }
                })
              )
            );

          yield* syncHash(false);

          return yield* Stream.fromEventListener(browser, "hashchange").pipe(
            Stream.runForEach(() => syncHash(true))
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
