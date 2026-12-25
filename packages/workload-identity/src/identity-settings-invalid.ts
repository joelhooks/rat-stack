import { Schema } from "effect";

export class IdentitySettingsInvalid extends Schema.TaggedError<
  IdentitySettingsInvalid,
  { readonly brand: unique symbol }
>()("IdentitySettingsInvalid", {
  paths: Schema.Array(Schema.String),
  profile: Schema.Literals(["github", "supabase", "vercel"]),
}) {
  override get message() {
    return `The ${this.profile} identity settings are invalid at ${this.paths.join(", ")}. Every setting must name one exact value, so no caller is let in by accident. Fix: correct those settings; \`packages/workload-identity/README.md\` lists what each one accepts.`;
  }
}
