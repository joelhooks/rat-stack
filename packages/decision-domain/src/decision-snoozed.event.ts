import * as Domain from "@alchemy.run/domain";

import { Timestamp } from "./values.ts";

export class DecisionSnoozed extends Domain.Event("DecisionSnoozed", {
  snoozedUntil: Timestamp,
  snoozedAt: Timestamp,
}) {}
