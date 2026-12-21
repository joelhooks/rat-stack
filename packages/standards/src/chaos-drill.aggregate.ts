import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { AcknowledgeDrillAlarm } from "./acknowledge-drill-alarm.command.ts";
import { DrillAlarmAcknowledged } from "./drill-alarm-acknowledged.event.ts";
import { DrillResultRecorded } from "./drill-result-recorded.event.ts";
import { NoActiveDrillAlarm } from "./no-active-drill-alarm.rejection.ts";
import { RecordDrillResult } from "./record-drill-result.command.ts";
import { DrillId, NonNegativeInt, PositiveInt } from "./values.ts";

const ChaosDrillState = Schema.Struct({
  runIds: Schema.Array(Schema.String),
  totalRuns: NonNegativeInt,
  consecutiveFailures: NonNegativeInt,
  latestRtoMs: Schema.NullOr(NonNegativeInt),
  worstRtoMs: NonNegativeInt,
  budgetRtoMs: Schema.NullOr(PositiveInt),
  alarmActive: Schema.Boolean,
  remediationRef: Schema.NullOr(Schema.NonEmptyString),
});

export class ChaosDrill extends Domain.Aggregate(
  "ChaosDrill",
  {
    id: DrillId,
    state: ChaosDrillState,
    initial: {
      runIds: [],
      totalRuns: 0,
      consecutiveFailures: 0,
      latestRtoMs: null,
      worstRtoMs: 0,
      budgetRtoMs: null,
      alarmActive: false,
      remediationRef: null,
    },
    commands: [RecordDrillResult, AcknowledgeDrillAlarm],
    decide: {
      RecordDrillResult: (state, command) => {
        if (state.runIds.includes(command.drillRunId)) {
          return [];
        }

        const passed =
          command.lostEvents === 0 &&
          command.measuredRtoMs <= command.budgetRtoMs;

        return [
          new DrillResultRecorded({
            drillRunId: command.drillRunId,
            rung: command.rung,
            host: command.host,
            measuredRtoMs: command.measuredRtoMs,
            budgetRtoMs: command.budgetRtoMs,
            eventsReplayed: command.eventsReplayed,
            lostEvents: command.lostEvents,
            passed,
            observedAt: command.observedAt,
          }),
        ];
      },
      AcknowledgeDrillAlarm: (state, command) => {
        if (!state.alarmActive) {
          return new NoActiveDrillAlarm();
        }

        return [
          new DrillAlarmAcknowledged({
            remediationRef: command.remediationRef,
            acknowledgedAt: command.acknowledgedAt,
          }),
        ];
      },
    },
    evolve: {
      DrillResultRecorded: (state, event) => ({
        runIds: [...state.runIds, event.drillRunId],
        totalRuns: state.totalRuns + 1,
        consecutiveFailures: event.passed ? 0 : state.consecutiveFailures + 1,
        latestRtoMs: event.measuredRtoMs,
        worstRtoMs: Math.max(state.worstRtoMs, event.measuredRtoMs),
        budgetRtoMs: event.budgetRtoMs,
        alarmActive: !event.passed,
        remediationRef: event.passed ? null : state.remediationRef,
      }),
      DrillAlarmAcknowledged: (state, event) => ({
        ...state,
        alarmActive: false,
        remediationRef: event.remediationRef,
      }),
    },
  },
  {
    description:
      "Tracks Rung 1-3 chaos engineering and recovery-time (RTO) drills, alarming on any lost event or budget regression.",
  }
) {}
