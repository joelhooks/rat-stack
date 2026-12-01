import { Schema } from "effect";

import {
  appleTouchIconPngBase64,
  faviconIcoBase64,
  ratSvg,
} from "../../../site/src/rat-icons.generated.js";
import type { ReaderPageFlags } from "../client/reader/model.js";
import { escapeAttribute, readerMetadataHead } from "../reader-metadata.js";

export const EffectUiAssets = Schema.Struct({
  entryScript: Schema.String,
  modulePreloads: Schema.Array(Schema.String),
  stylesheets: Schema.Array(Schema.String),
});

interface RenderedReader {
  readonly canonical?: string;
  readonly effectUi: {
    readonly assets: typeof EffectUiAssets.Type;
    readonly handoff: string;
  };
  readonly html: string;
  readonly ogUrl?: string;
  readonly title?: string;
}

type ReaderDocument = RenderedReader & { readonly readerHead: string };

const webMcpOriginTrialScript =
  '<script src="/assets/webmcp-origin-trial.js"></script>';

const iconHead = [
  '<meta name="color-scheme" content="light dark">',
  `<link rel="icon" sizes="48x48" href="data:image/x-icon;base64,${faviconIcoBase64}">`,
  `<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent(ratSvg)}">`,
  `<link rel="apple-touch-icon" href="data:image/png;base64,${appleTouchIconPngBase64}">`,
].join("\n");

export const withReaderHead = (
  application: RenderedReader,
  page: ReaderPageFlags
) => ({
  ...application,
  readerHead: readerMetadataHead(page.page.metadata, page.origin),
});

export const renderDocument = (application: ReaderDocument) => {
  const {
    effectUi: { assets: documentAssets, handoff },
    readerHead,
  } = application;

  const head = `${iconHead}\n${webMcpOriginTrialScript}\n${readerHead}${handoff}`;

  return [
    "<!doctype html>",
    '<html lang="en">',
    '<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">',
    `<title>${escapeAttribute(application.title ?? "")}</title>`,
    application.canonical === undefined
      ? ""
      : `<link rel="canonical" href="${escapeAttribute(application.canonical)}">`,
    application.ogUrl === undefined
      ? ""
      : `<meta property="og:url" content="${escapeAttribute(application.ogUrl)}">`,
    head,
    ...documentAssets.modulePreloads.map(
      (href) =>
        `<link rel="modulepreload" crossorigin href="${escapeAttribute(href)}">`
    ),
    ...documentAssets.stylesheets.map(
      (href) =>
        `<link rel="stylesheet" crossorigin href="${escapeAttribute(href)}">`
    ),
    `</head><body><div id="root">${application.html}</div>`,
    `<script type="module" crossorigin src="${escapeAttribute(documentAssets.entryScript)}"></script>`,
    "</body></html>",
  ].join("\n");
};
