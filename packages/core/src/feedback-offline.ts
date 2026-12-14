import { Schema } from "effect";

export const FEEDBACK_OFFLINE =
  "Feedback is offline. The app cannot reach its feedback inbox, so nothing was recorded. Fix: retry later, or open an issue at `https://github.com/joelhooks/rat-stack/issues/new/choose`.";

export class FeedbackOffline extends Schema.TaggedError<
  FeedbackOffline,
  { readonly brand: unique symbol }
>()("FeedbackOffline", { message: Schema.Literal(FEEDBACK_OFFLINE) }) {}
