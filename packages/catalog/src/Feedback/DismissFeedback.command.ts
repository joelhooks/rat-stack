import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { OperatorToken } from "../Operator.middleware.ts";
import { FeedbackId } from "./Feedback.id.ts";
import { UnreportedFeedback } from "./UnreportedFeedback.rejection.ts";

export class FeedbackDismissed extends Domain.Event("FeedbackDismissed", {
  why: Schema.NonEmptyString,
}) {}

export class DismissFeedback extends Domain.Command(
  "DismissFeedback",
  {
    target: FeedbackId,
    middleware: [OperatorToken],
    input: { why: Schema.NonEmptyString },
    events: [FeedbackDismissed],
    rejects: [UnreportedFeedback],
  },
  {
    description:
      "Dismiss reported feedback with an operator's reason. A later report reopens it.",
  }
) {}
