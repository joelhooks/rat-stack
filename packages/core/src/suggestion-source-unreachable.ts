import { Schema } from "effect";

export const sourceUnreachableMessage = (source: string) =>
  `Source \`${source}\` did not resolve. Every source must answer over https within 5 seconds and must not be missing. Fix: open it in a browser, then retry with a working \`https://\` URL.`;

export class SuggestionSourceUnreachable extends Schema.TaggedError<
  SuggestionSourceUnreachable,
  { readonly brand: unique symbol }
>()("SuggestionSourceUnreachable", {
  source: Schema.String,
  message: Schema.String,
}) {}
