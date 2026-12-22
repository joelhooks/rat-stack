import * as Domain from "@alchemy.run/domain";

import { Revision, SubmissionKey, Timestamp } from "./values.ts";

export class DecisionUndone extends Domain.Event("DecisionUndone", {
  submissionKey: SubmissionKey,
  cardRevision: Revision,
  undoneAt: Timestamp,
}) {}
