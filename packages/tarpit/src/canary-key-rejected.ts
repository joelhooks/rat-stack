import { Schema } from "effect";

export const MIN_KEY_BYTES = 32;

export const TARPIT_KEY_VARIABLE = "TARPIT_HMAC_KEY";

export class CanaryKeyRejected extends Schema.TaggedError<
  CanaryKeyRejected,
  { readonly brand: unique symbol }
>()("CanaryKeyRejected", {
  reason: Schema.Literals(["not-hex", "too-short", "unusable"]),
}) {
  override get message() {
    return `The tarpit HMAC key was rejected as ${this.reason}. A weak key lets a visitor forge canaries and game tokens. Fix: supply at least ${MIN_KEY_BYTES} random bytes as hex in \`${TARPIT_KEY_VARIABLE}\`.`;
  }
}
