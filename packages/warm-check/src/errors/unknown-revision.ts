import { Schema } from "effect";

export class UnknownRevision extends Schema.TaggedError<
  UnknownRevision,
  { readonly brand: unique symbol }
>()("UnknownRevision", { revision: Schema.String }) {
  override get message() {
    return `Git could not list the files changed since \`${this.revision}\`. Nothing was checked. Fix: pass a revision this checkout has, such as \`HEAD\` or \`origin/main\`.`;
  }
}
