import { Schema } from "effect";

export class CheckerUnavailable extends Schema.TaggedError<
  CheckerUnavailable,
  { readonly brand: unique symbol }
>()("CheckerUnavailable", {
  cause: Schema.optionalKey(Schema.Defect()),
  detail: Schema.String,
}) {
  override get message() {
    return `The type checker could not finish: ${this.detail}. This is not a clean result. Fix: run \`pnpm install\`, then \`pnpm check\`.`;
  }
}
