import { Schema } from "effect";

export class PackageNotFound extends Schema.TaggedError<
  PackageNotFound,
  { readonly brand: unique symbol }
>()("PackageNotFound", { package: Schema.String }) {
  override get message() {
    return `No workspace in this checkout depends on \`${this.package}\`. Lookups only read installed pins. Fix: check the name, or pass \`from\` for the workspace that installs it.`;
  }
}
