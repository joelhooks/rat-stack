import { HtmlHydrate } from "@effect/ui/html";
import { Cause, Effect, Schema, Stream } from "effect";

import { docsCommands } from "./command.js";
import { DocsPage } from "./component.js";
import { DocsLocation } from "./location.js";
import { Message } from "./message.js";
import { DocsHandoff, docsHandoffId, docsRootId } from "./model.js";

const decodeHandoff = Schema.decodeEffect(Schema.fromJsonString(DocsHandoff));

export const hydrateDocs = (page: Document) =>
  Effect.gen(function* hydrateDocsPage() {
    const container = page.querySelector<HTMLDivElement>(`#${docsRootId}`);
    const payload = page.querySelector(`#${docsHandoffId}`);
    const browser = page.defaultView;

    if (container === null || payload === null || browser === null) {
      return yield* Effect.logError(
        "Docs hydration failed: missing root, handoff, or browser window"
      );
    }

    const { props, state } = yield* decodeHandoff(payload.textContent ?? "");

    const draft =
      container.querySelector<HTMLInputElement>("#docs-query")?.value ?? "";

    const hrefs = Stream.fromEventListener(browser, "popstate").pipe(
      Stream.map(() => browser.location.href)
    );

    const root = yield* HtmlHydrate.hydrateEffect(
      DocsPage,
      props,
      container,
      state
    ).pipe(Effect.provideService(DocsLocation, hrefs));

    yield* root.adopted;

    const { href } = browser.location;

    root.send(
      Message.ChangedUrl(draft.length === 0 ? { href } : { draft, href })
    );

    container.dataset.hydrated = "true";

    return yield* Effect.never;
  }).pipe(
    Effect.provide(docsCommands),
    Effect.scoped,
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logError("Docs hydration failed", cause)
    )
  );
