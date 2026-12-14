import { Schema } from "effect";

export const FEEDBACK_UNCONFIRMED =
  "Feedback is unconfirmed. The app sent the report to its inbox but got no answer, so it may or may not be recorded. Fix: call `send_feedback` again later with the same report; an identical report merges onto the same entry.";

export class FeedbackUnconfirmed extends Schema.TaggedError<
  FeedbackUnconfirmed,
  { readonly brand: unique symbol }
>()("FeedbackUnconfirmed", {
  message: Schema.Literal(FEEDBACK_UNCONFIRMED),
}) {}
