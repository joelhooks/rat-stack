import { Schema } from "effect";

import { ReaderNodeSchema } from "./client/reader-node.js";

export const ReaderVideoMetadata = Schema.Struct({
  "@context": Schema.Literal("https://schema.org"),
  "@type": Schema.Literal("VideoObject"),
  description: Schema.String,
  duration: Schema.String,
  embedUrl: Schema.String,
  name: Schema.String,
  thumbnailUrl: Schema.String,
  uploadDate: Schema.String,
  url: Schema.String,
});

export const ReaderMetadata = Schema.Struct({
  canonicalPath: Schema.String,
  dateModified: Schema.optional(Schema.String),
  datePublished: Schema.optional(Schema.String),
  description: Schema.String,
  discoveryLinks: Schema.Array(
    Schema.Struct({
      href: Schema.String,
      rel: Schema.String,
      type: Schema.String,
    })
  ),
  jsonLd: Schema.Literals(["WebSite", "TechArticle", "none"]),
  ogImageAlt: Schema.NonEmptyString,
  ogImagePath: Schema.String,
  robots: Schema.Literals(["index", "noindex"]),
  title: Schema.String,
  video: Schema.optional(ReaderVideoMetadata),
});

export const ReaderReferences = Schema.Struct({
  connections: Schema.optionalKey(Schema.Array(ReaderNodeSchema)),
  anchors: Schema.Array(
    Schema.Struct({ id: Schema.String, text: Schema.String })
  ),
  backlinks: Schema.Array(
    Schema.Struct({
      context: Schema.String,
      description: Schema.String,
      route: Schema.String,
      title: Schema.String,
    })
  ),
  lastChange: Schema.optional(
    Schema.Struct({
      date: Schema.String,
      hash: Schema.String,
      short: Schema.String,
    })
  ),
});

export const ReaderPageDescriptor = Schema.Struct({
  generation: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
  metadata: ReaderMetadata,
  path: Schema.String,
  sourcePath: Schema.String,
  status: Schema.Int,
});

export type ReaderPageMetadata = typeof ReaderMetadata.Type;
