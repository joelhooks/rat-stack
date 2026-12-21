import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class DrillAlarmAcknowledged extends Domain.Event(
  "DrillAlarmAcknowledged",
  {
    remediationRef: Schema.NonEmptyString,
    acknowledgedAt: Schema.DateTimeUtcFromString,
  }
) {}
