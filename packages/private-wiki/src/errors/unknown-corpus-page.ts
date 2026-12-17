import { Schema } from "effect";

export class UnknownCorpusPage extends Schema.TaggedError<
  UnknownCorpusPage,
  { readonly brand: unique symbol }
>()("UnknownCorpusPage", {
  id: Schema.String,
}) {
  override get message() {
    return `Unknown private wiki page: ${this.id}`;
  }
}
