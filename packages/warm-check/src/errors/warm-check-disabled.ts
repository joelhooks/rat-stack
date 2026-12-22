import { Schema } from "effect";

export class WarmCheckDisabled extends Schema.TaggedError<
  WarmCheckDisabled,
  { readonly brand: unique symbol }
>()("WarmCheckDisabled", { tool: Schema.String }) {
  override get message() {
    return `\`${this.tool}\` is turned off here. Nothing was checked. Fix: run \`pnpm check\`, or provide \`warmCheckLayer\`.`;
  }
}
