import { Schema } from "effect";

export class SymbolNotFound extends Schema.TaggedError<
  SymbolNotFound,
  { readonly brand: unique symbol }
>()("SymbolNotFound", {
  exported: Schema.String,
  module: Schema.String,
  version: Schema.String,
}) {
  override get message() {
    return `\`${this.module}\` at ${this.version} does not export \`${this.exported}\`. The installed declarations were read. Fix: call \`find_symbol\` to see where the name is exported.`;
  }
}
