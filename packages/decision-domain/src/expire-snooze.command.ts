import * as Domain from "@alchemy.run/domain";

import { SnoozeExpired } from "./snooze-expired.event.ts";
import { DecisionId, Timestamp } from "./values.ts";

export class ExpireSnooze extends Domain.Command(
  "ExpireSnooze",
  {
    target: DecisionId,

    input: {
      snoozedUntil: Timestamp,
    },
    events: [SnoozeExpired],
    rejects: [],
  },
  {
    description:
      "Bring a snoozed decision back when its time comes. The model schedules this itself.",
  }
) {}
