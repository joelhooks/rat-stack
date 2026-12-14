import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { OperatorToken } from "../Operator.middleware.ts";
import { FeedbackId } from "./Feedback.id.ts";
import { UnreportedFeedback } from "./UnreportedFeedback.rejection.ts";

export class FeedbackResolved extends Domain.Event("FeedbackResolved", {
  why: Schema.NonEmptyString,
}) {}

export class ResolveFeedback extends Domain.Command(
  "ResolveFeedback",
  {
    target: FeedbackId,
    middleware: [OperatorToken],
    input: { why: Schema.NonEmptyString },
    events: [FeedbackResolved],
    rejects: [UnreportedFeedback],
  },
  {
    description:
      "Mark reported feedback resolved with an operator's reason. A later report reopens it.",
  }
) {}
