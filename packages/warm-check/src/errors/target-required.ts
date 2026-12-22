import { Schema } from "effect";

export class TargetRequired extends Schema.TaggedError<
  TargetRequired,
  { readonly brand: unique symbol }
>()("TargetRequired", { scope: Schema.String }) {
  override get message() {
    return `The \`${this.scope}\` scope needs a target. Nothing was checked. Fix: pass a file path in \`target\`.`;
  }
}
