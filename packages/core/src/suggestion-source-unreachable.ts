import { Schema } from "effect";

export const SUGGESTION_SOURCE_MAX_LENGTH = 2048;

export const sourceUnreachableMessage = (source: string) =>
  `Source \`${source}\` did not resolve. Every source must answer over https within 5 seconds, must not be missing, and must land on a public address of at most ${SUGGESTION_SOURCE_MAX_LENGTH} characters after redirects. Fix: open it in a browser, then retry with the working \`https://\` URL it ends on.`;

export class SuggestionSourceUnreachable extends Schema.TaggedError<
  SuggestionSourceUnreachable,
  { readonly brand: unique symbol }
>()("SuggestionSourceUnreachable", {
  source: Schema.String,
  message: Schema.String,
}) {}
