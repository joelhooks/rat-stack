import { Effect, Schema } from "effect";
import { HtmlServer } from "effect/ui/html";

import { docsCommands } from "../client/docs/command.js";
import { DocsPage } from "../client/docs/component.js";
import {
  DocsHandoff,
  docsHandoffId,
  docsRootId,
} from "../client/docs/model.js";
import type { ReaderPageFlags } from "../client/reader/model.js";
import { withReaderHead } from "./reader-document.js";
import type { EffectUiAssets } from "./reader-document.js";
import { readerProps } from "./reader-effect-ui-props.js";
import { renderEffectUiCafe } from "./reader-effect-ui.js";

export const renderDocsPage = Effect.fn("reader.renderDocsPage")(
  function* renderDocsPage(
    page: ReaderPageFlags,
    assets: typeof EffectUiAssets.Type
  ) {
    const props = readerProps(page).showAgentGuide
      ? {}
      : { showAgentGuide: false };

    const rendered = yield* HtmlServer.renderToHtml(DocsPage, props).pipe(
      Effect.provide(docsCommands)
    );

    const handoff = yield* Schema.encodeEffect(DocsHandoff)({
      props,
      state: rendered.state,
    });

    const application = yield* renderEffectUiCafe(
      page,
      docsRootId,
      rendered.html,
      docsHandoffId,
      handoff,
      assets
    );

    return withReaderHead(application, page);
  }
);
