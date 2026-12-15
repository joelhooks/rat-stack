import { Schema } from "effect";

export class AuthorizationDenied extends Schema.TaggedError<
  AuthorizationDenied,
  { readonly brand: unique symbol }
>()(
  "AuthorizationDenied",
  {
    capabilityName: Schema.String,
    verdict: Schema.Literals([
      "unauthenticated",
      "forbidden",
      "unknown-fail-closed",
    ]),
    reason: Schema.String,
  },
  { description: "AuthorizationDenied" }
) {
  static refusal(
    capabilityName: string,
    verdict: AuthorizationDenied["verdict"]
  ) {
    const reasons = {
      unauthenticated: "Authentication is required",
      forbidden: "Access is forbidden",
      "unknown-fail-closed": "Authorization is unavailable",
    };

    return new AuthorizationDenied({
      capabilityName,
      reason: reasons[verdict],
      verdict,
    });
  }

  override get message(): string {
    return `${this.reason} for ${this.capabilityName} (${this.verdict})`;
  }
}
