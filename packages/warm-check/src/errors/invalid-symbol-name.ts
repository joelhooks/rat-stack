import { Schema } from "effect";

export class InvalidSymbolName extends Schema.TaggedError<
  InvalidSymbolName,
  { readonly brand: unique symbol }
>()("InvalidSymbolName", { symbol: Schema.String }) {
  override get message() {
    return `\`${this.symbol}\` is not a module and an export. The module picks the declaration file. Fix: write it as \`effect/Effect#retry\`, or call \`find_symbol\` first.`;
  }
}
