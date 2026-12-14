import * as Domain from "@alchemy.run/domain";

export class UnreportedFeedback extends Domain.Rejection(
  "UnreportedFeedback",
  {},
  {
    description:
      "Record feedback with RecordFeedback before resolving or dismissing it.",
  }
) {}
