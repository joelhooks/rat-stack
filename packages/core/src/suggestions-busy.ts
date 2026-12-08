import { Schema } from "effect";

export const SUGGESTIONS_BUSY =
  "Too many suggestions from this address. The limit is five a minute. Fix: wait a minute, then retry with the same `ticket`.";

export class SuggestionsBusy extends Schema.TaggedError<
  SuggestionsBusy,
  { readonly brand: unique symbol }
>()("SuggestionsBusy", { message: Schema.Literal(SUGGESTIONS_BUSY) }) {}
