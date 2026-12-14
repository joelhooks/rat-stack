import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { OperatorToken } from "../Operator.middleware.ts";
import { FeedbackId } from "./Feedback.id.ts";
import { FeedbackDetail } from "./FeedbackDetail.ts";

export const FeedbackSubmission = Schema.NonEmptyString.check(
  Schema.isMaxLength(64)
);

export class FeedbackReported extends Domain.Event("FeedbackReported", {
  feedback: FeedbackDetail,
  submission: FeedbackSubmission,
  observedAt: Schema.DateTimeUtcFromString,
}) {}

export class RecordFeedback extends Domain.Command(
  "RecordFeedback",
  {
    target: FeedbackId,
    middleware: [OperatorToken],
    input: {
      feedback: FeedbackDetail,
      submission: FeedbackSubmission,
      observedAt: Schema.DateTimeUtcFromString,
    },
    events: [FeedbackReported],
    reply: { outcome: Schema.Literals(["new", "merged"]) },
  },
  {
    description:
      "Record one report of agent feedback. Reports with the same id merge and count up; repeating a report with the same submission changes nothing, so a retried send is never counted twice. A report after ResolveFeedback or DismissFeedback reopens the feedback.",
  }
) {}
