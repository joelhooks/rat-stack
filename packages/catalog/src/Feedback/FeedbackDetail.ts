import * as Schema from "effect/Schema";

import { PlainText } from "../PlainText.ts";

export const FeedbackKind = Schema.Literals([
  "bug",
  "confusing",
  "missing_capability",
  "wrong_docs",
  "other",
]);

export const maximumFeedbackSubject = 120;

export const maximumFeedbackStory = 2000;

export const maximumFeedbackWorkaround = 1000;

export const maximumFeedbackAgent = 80;

const feedbackText = (field: string, maximumLength: number) =>
  PlainText(
    maximumLength,
    `Feedback ${field} is plain text without control or text-direction characters.`
  );

export const FeedbackDetail = Schema.Struct({
  kind: FeedbackKind,
  subject: feedbackText("subject", maximumFeedbackSubject),
  expected: feedbackText("expected", maximumFeedbackStory),
  actual: feedbackText("actual", maximumFeedbackStory),
  workaround: Schema.optionalKey(
    feedbackText("workaround", maximumFeedbackWorkaround)
  ),
  agent: Schema.optionalKey(feedbackText("agent", maximumFeedbackAgent)),
});
