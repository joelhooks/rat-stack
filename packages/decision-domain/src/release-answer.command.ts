import * as Domain from "@alchemy.run/domain";

import { AnswerReleased } from "./answer-released.event.ts";
import { DecisionId, SubmissionKey } from "./values.ts";

export class ReleaseAnswer extends Domain.Command(
  "ReleaseAnswer",
  {
    target: DecisionId,

    input: {
      submissionKey: SubmissionKey,
    },
    events: [AnswerReleased],
    rejects: [],
  },
  {
    description:
      "Mark an answer final once its undo window has closed. The model schedules this itself.",
  }
) {}
