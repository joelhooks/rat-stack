import { Schema } from "effect";

export class EndpointUnavailable extends Schema.TaggedError<
  EndpointUnavailable,
  { readonly brand: unique symbol }
>()("EndpointUnavailable", {
  cause: Schema.optionalKey(Schema.Defect()),
  directory: Schema.String,
}) {
  override get message() {
    return `\`${this.directory}\` is not a private folder this user owns. Another user could answer checks from it. Fix: set \`XDG_RUNTIME_DIR\` to a folder only you can open.`;
  }
}
