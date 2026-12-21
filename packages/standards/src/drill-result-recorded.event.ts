import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { DrillHost, DrillRung, NonNegativeInt, PositiveInt } from "./values.ts";

export class DrillResultRecorded extends Domain.Event("DrillResultRecorded", {
  drillRunId: Schema.NonEmptyString,
  rung: DrillRung,
  host: DrillHost,
  measuredRtoMs: NonNegativeInt,
  budgetRtoMs: PositiveInt,
  eventsReplayed: NonNegativeInt,
  lostEvents: NonNegativeInt,
  passed: Schema.Boolean,
  observedAt: Schema.DateTimeUtcFromString,
}) {}
