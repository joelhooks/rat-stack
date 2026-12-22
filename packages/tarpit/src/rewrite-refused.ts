import { Schema } from "effect";

export class RewriteRefused extends Schema.TaggedError<
  RewriteRefused,
  { readonly brand: unique symbol }
>()("RewriteRefused", {
  reason: Schema.Literals(["unlisted", "well-known"]),
  source: Schema.String,
}) {
  override get message() {
    return this.reason === "well-known"
      ? `The tarpit will not rewrite ${this.source}. Certificates and account recovery depend on \`/.well-known\`. Fix: remove it from \`decoys\`.`
      : `The tarpit will not rewrite ${this.source}. Only an exact listed decoy keeps real pages out of the tarpit. Fix: choose from \`decoyPaths\`.`;
  }
}
