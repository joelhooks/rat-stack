import { Schema } from "effect";

export const SUGGESTIONS_OFFLINE =
  "Suggestions are offline. The site cannot reach its review queue, so nothing was recorded. Fix: retry later, or use the issue forms at `https://github.com/joelhooks/rat-stack/issues/new/choose`.";

export class SuggestionsOffline extends Schema.TaggedError<
  SuggestionsOffline,
  { readonly brand: unique symbol }
>()("SuggestionsOffline", { message: Schema.Literal(SUGGESTIONS_OFFLINE) }) {}
