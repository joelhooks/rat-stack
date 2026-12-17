import { Schema } from "effect";

export class CorpusAccessDenied extends Schema.TaggedError<
  CorpusAccessDenied,
  { readonly brand: unique symbol }
>()("CorpusAccessDenied", {
  reason: Schema.Literals([
    "invalid-credentials",
    "missing-credentials",
    "public-surface-forbidden",
  ]),
}) {
  override get message() {
    return `Private wiki access denied (${this.reason})`;
  }
}
