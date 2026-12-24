import { Schema } from "effect";

export class IssuerKeysUnavailable extends Schema.TaggedError<
  IssuerKeysUnavailable,
  { readonly brand: unique symbol }
>()("IssuerKeysUnavailable", {
  reason: Schema.Literals(["timeout", "unreachable", "unusable"]),
  stage: Schema.Literal("keys"),
}) {
  override get message() {
    return `Identity not checked, because the issuer's keys were not available: ${this.reason}.`;
  }
}
