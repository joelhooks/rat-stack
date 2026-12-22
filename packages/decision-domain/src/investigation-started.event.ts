import * as Domain from "@alchemy.run/domain";

import { SideChatRef, Timestamp } from "./values.ts";

export class InvestigationStarted extends Domain.Event("InvestigationStarted", {
  sideChatRef: SideChatRef,
  snoozedUntil: Timestamp,
  startedAt: Timestamp,
}) {}
