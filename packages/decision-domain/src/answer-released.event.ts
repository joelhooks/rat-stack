import * as Domain from "@alchemy.run/domain";

import { DecisionId, SubmissionKey, Timestamp } from "./values.ts";

export class AnswerReleased extends Domain.Event("AnswerReleased", {
  cardId: DecisionId,
  submissionKey: SubmissionKey,
  executableAt: Timestamp,
  releasedAt: Timestamp,
}) {}
