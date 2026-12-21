import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { DrillAlarmAcknowledged } from "./drill-alarm-acknowledged.event.ts";
import { NoActiveDrillAlarm } from "./no-active-drill-alarm.rejection.ts";
import { OperatorToken } from "./operator.middleware.ts";
import { DrillId } from "./values.ts";

export class AcknowledgeDrillAlarm extends Domain.Command(
  "AcknowledgeDrillAlarm",
  {
    target: DrillId,
    middleware: [OperatorToken],
    input: {
      remediationRef: Schema.NonEmptyString,
      acknowledgedAt: Schema.DateTimeUtcFromString,
    },
    events: [DrillAlarmAcknowledged],
    rejects: [NoActiveDrillAlarm],
  },
  {
    description:
      "Acknowledge an active chaos-drill RTO regression alarm with a remediation reference.",
  }
) {}
