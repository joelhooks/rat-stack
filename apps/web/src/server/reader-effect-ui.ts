import { Html, HtmlServer } from "@effect/ui/html";
import { Effect, Schema } from "effect";

import {
  ReaderMessage,
  ReaderModel,
  ReaderProps,
} from "../client/reader-effect-ui/model.js";
import type { ReaderPageFlags } from "../client/reader/model.js";
import { view } from "../features/reader-effect-ui/view.js";
import type { EffectUiAssets } from "./reader-document.js";
import { readerProps } from "./reader-effect-ui-props.js";

export const effectUiDocument = (
  assets: typeof EffectUiAssets.Type,
  handoffId: string,
  handoff: Parameters<typeof HtmlServer.serializeState>[0]
) => ({
  effectUi: {
    assets,
    handoff: `<script type="application/json" id="${handoffId}">${HtmlServer.serializeState(handoff)}</script>`,
  },
});

const cafeSlot = "cafe-content-slot";

const CafeChrome = Html.component({
  name: "CafeChrome",
  props: ReaderProps,
  model: ReaderModel,
  message: ReaderMessage,
}).make({
  init: () => ({ clipboard: "unknown", copyStatuses: {} }),
  update: ($) => $.model,
  view: (h, model) =>
    view(h, h.props, model, (slot) => slot.div.attr("id", cafeSlot)),
});

class MissingCafeSlot extends Schema.TaggedError<
  MissingCafeSlot,
  { readonly brand: unique symbol }
>()("MissingCafeSlot", { path: Schema.String }) {}

export const renderEffectUiCafe = Effect.fn("reader.renderEffectUiCafe")(
  function* renderEffectUiCafe(
    page: ReaderPageFlags,
    rootId: string,
    html: string,
    handoffId: string,
    handoff: Parameters<typeof HtmlServer.serializeState>[0],
    assets: typeof EffectUiAssets.Type
  ) {
    const { html: chrome } = yield* HtmlServer.renderToHtml(
      CafeChrome,
      readerProps(page)
    );

    const slot = `<div id="${cafeSlot}"></div>`;
    const offset = chrome.indexOf(slot);

    if (offset === -1 || offset !== chrome.lastIndexOf(slot)) {
      return yield* new MissingCafeSlot({ path: page.page.path });
    }

    const canonical = `${page.origin}${page.page.metadata.canonicalPath}`;

    return {
      canonical,
      html: `${chrome.slice(0, offset)}<div id="${rootId}">${html}</div>${chrome.slice(offset + slot.length)}`,
      ogUrl: canonical,
      title: page.page.metadata.title,
      ...effectUiDocument(assets, handoffId, handoff),
    };
  }
);
