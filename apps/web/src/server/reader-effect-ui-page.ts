import { Effect, Option, Schema } from "effect";
import { HtmlServer } from "effect/ui/html";

import { ReaderPage } from "../client/reader-effect-ui/component.js";
import {
  ReaderHandoff,
  readerHandoffId,
  readerRootId,
} from "../client/reader-effect-ui/model.js";
import type { ReaderPageFlags } from "../client/reader/model.js";
import { moduleLoadFailed } from "../module-load.js";
import { withReaderHead } from "./reader-document.js";
import type { EffectUiAssets } from "./reader-document.js";
import { readerProps } from "./reader-effect-ui-props.js";
import { effectUiDocument } from "./reader-effect-ui.js";

class UnprojectedReaderBlocks extends Schema.TaggedError<
  UnprojectedReaderBlocks,
  { readonly brand: unique symbol }
>()("UnprojectedReaderBlocks", { path: Schema.String, blocks: Schema.Int }) {}

const encodeHandoff = Schema.encodeEffect(ReaderHandoff);

export const renderEffectUiReader = Effect.fn("reader.renderEffectUi")(
  function* renderEffectUiReader(
    page: ReaderPageFlags,
    assets: typeof EffectUiAssets.Type,
    component?: typeof ReaderPage
  ) {
    if (page.blocks.length > 0) {
      return yield* new UnprojectedReaderBlocks({
        blocks: page.blocks.length,
        path: page.page.path,
      });
    }

    const props = readerProps(page);

    const reader =
      component ??
      (Option.isSome(props.tube)
        ? (yield* Effect.tryPromise({
            catch: moduleLoadFailed("tube-reader"),
            try: () => import("../client/tube/reader.js"),
          })).TubeReaderPage
        : ReaderPage);

    const rendered = yield* HtmlServer.renderToHtml(reader, props);
    const handoff = yield* encodeHandoff({ props, state: rendered.state });
    const canonical = `${page.origin}${page.page.metadata.canonicalPath}`;

    return withReaderHead(
      {
        canonical,
        html: `<div id="${readerRootId}">${rendered.html}</div>`,
        ogUrl: canonical,
        title: page.page.metadata.title,
        ...effectUiDocument(assets, readerHandoffId, handoff),
      },
      page
    );
  }
);
