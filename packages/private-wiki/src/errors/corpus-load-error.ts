import { Schema } from "effect";

export class CorpusLoadError extends Schema.TaggedError<
  CorpusLoadError,
  { readonly brand: unique symbol }
>()("CorpusLoadError", {
  cause: Schema.optionalKey(Schema.Defect()),
  path: Schema.String,
  reason: Schema.Literals(["missing", "unreadable"]),
}) {
  override get message() {
    return `Could not load private wiki corpus at ${this.path} (${this.reason})`;
  }
}
