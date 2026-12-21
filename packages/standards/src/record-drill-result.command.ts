import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { DrillResultRecorded } from "./drill-result-recorded.event.ts";
import { OperatorToken } from "./operator.middleware.ts";
import {
  DrillHost,
  DrillId,
  DrillRung,
  NonNegativeInt,
  PositiveInt,
} from "./values.ts";

export class RecordDrillResult extends Domain.Command(
  "RecordDrillResult",
  {
    target: DrillId,
    middleware: [OperatorToken],
    input: {
      drillRunId: Schema.NonEmptyString,
      rung: DrillRung,
      host: DrillHost,
      measuredRtoMs: NonNegativeInt,
      budgetRtoMs: PositiveInt,
      eventsReplayed: NonNegativeInt,
      lostEvents: NonNegativeInt,
      observedAt: Schema.DateTimeUtcFromString,
    },
    events: [DrillResultRecorded],
    rejects: [],
  },
  {
    description:
      "Record one idempotent chaos-recovery drill run and evaluate its RTO and zero-loss budget.",
  }
) {}
