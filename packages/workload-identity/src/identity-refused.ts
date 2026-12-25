import { Schema } from "effect";

export const RefusalReason = Schema.Literals([
  "algorithm",
  "audience",
  "claims",
  "expired",
  "issuer",
  "malformed",
  "not-granted",
  "not-yet-valid",
  "signature",
  "too-old",
  "unknown-key",
]);

export class IdentityRefused extends Schema.TaggedError<
  IdentityRefused,
  { readonly brand: unique symbol }
>()("IdentityRefused", {
  reason: RefusalReason,
  stage: Schema.Literals(["grant", "token"]),
}) {
  override get message() {
    return `Identity refused at the ${this.stage} stage: ${this.reason}.`;
  }
}
