import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { OperatorToken } from "../Operator.middleware.ts";
import { FeedbackId } from "./Feedback.id.ts";
import { FeedbackDetail } from "./FeedbackDetail.ts";

export class FeedbackReported extends Domain.Event("FeedbackReported", {
  feedback: FeedbackDetail,
  observedAt: Schema.DateTimeUtcFromString,
}) {}

export class RecordFeedback extends Domain.Command(
  "RecordFeedback",
  {
    target: FeedbackId,
    middleware: [OperatorToken],
    input: {
      feedback: FeedbackDetail,
      observedAt: Schema.DateTimeUtcFromString,
    },
    events: [FeedbackReported],
    reply: { outcome: Schema.Literals(["new", "merged"]) },
  },
  {
    description:
      "Record one report of agent feedback. Reports with the same id merge and count up; repeating a report with the same observedAt changes nothing. A report after ResolveFeedback or DismissFeedback reopens the feedback.",
  }
) {}
