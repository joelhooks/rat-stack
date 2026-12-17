import { Schema } from "effect";

export class PrivateWikiUnavailable extends Schema.TaggedError<
  PrivateWikiUnavailable,
  { readonly brand: unique symbol }
>()("PrivateWikiUnavailable", {
  reason: Schema.Literals(["disabled"]),
}) {
  override get message() {
    return `Private wiki cartridge is unavailable (${this.reason})`;
  }
}
