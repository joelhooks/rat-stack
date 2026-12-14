import { Schema } from "effect";

export const FEEDBACK_BUSY =
  "Too much feedback from this address. The limit is five reports a minute. Fix: wait a minute, then call `send_feedback` again with the same report.";

export class FeedbackBusy extends Schema.TaggedError<
  FeedbackBusy,
  { readonly brand: unique symbol }
>()("FeedbackBusy", { message: Schema.Literal(FEEDBACK_BUSY) }) {}
