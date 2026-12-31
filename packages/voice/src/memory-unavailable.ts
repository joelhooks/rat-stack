import { Schema } from "effect";

export class MemoryUnavailable extends Schema.TaggedError<
  MemoryUnavailable,
  { readonly brand: unique symbol }
>()("MemoryUnavailable", {}) {
  override get message() {
    return `${this._tag}. Continue without recall or try a fresh lookup.`;
  }
}
