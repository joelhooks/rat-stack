import { Schema } from "effect";

export class InvalidSessionToken extends Schema.TaggedError<
  InvalidSessionToken,
  { readonly brand: unique symbol }
>()("InvalidSessionToken", {
  reason: Schema.Literals(["expired", "malformed", "signature"]),
}) {
  override get message() {
    return `Private wiki session token rejected (${this.reason})`;
  }
}
