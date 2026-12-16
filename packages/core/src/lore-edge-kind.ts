import { Schema } from "effect";

export const LoreEdgeKind = Schema.Literals([
  "link",
  "citation",
  "mention",
  "explained-by",
  "demonstrated-by",
  "verified-by",
  "enforced-by",
  "exception-to",
  "inspired-by",
  "features",
  "related-topic",
]);
