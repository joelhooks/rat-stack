import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { AcknowledgeDrift } from "./acknowledge-drift.command.ts";
import { CharterMigration } from "./charter-migration.command.ts";
import { DriftAcknowledged } from "./drift-acknowledged.event.ts";
import { DriftResolved } from "./drift-resolved.event.ts";
import { MigrationChartered } from "./migration-chartered.event.ts";
import { ObservationRecorded } from "./observation-recorded.event.ts";
import { RecordObservation } from "./record-observation.command.ts";
import { ResolveDrift } from "./resolve-drift.command.ts";
import { UnobservedRepo } from "./unobserved-repo.rejection.ts";
import {
  DriftStatus,
  hasActiveDrift,
  nextStatusForObservation,
  PinDrift,
  RepoId,
  RepoMetrics,
} from "./values.ts";

const observationKeyOf = (source: string, observedAt: DateTime.Utc): string =>
  `${String(source.length)}:${source}:${DateTime.formatIsoDateUtc(observedAt)}`;

const RepoStandardState = Schema.Struct({
  observed: Schema.Boolean,
  observationKeys: Schema.Array(Schema.String),
  status: DriftStatus,
  baselineRef: Schema.NullOr(Schema.NonEmptyString),
  pinDrifts: Schema.Array(PinDrift),
  metrics: Schema.NullOr(RepoMetrics),
  acknowledgementReason: Schema.NullOr(Schema.NonEmptyString),
  charterRef: Schema.NullOr(Schema.NonEmptyString),
});

export class RepoStandard extends Domain.Aggregate(
  "RepoStandard",
  {
    id: RepoId,
    state: RepoStandardState,
    initial: {
      observed: false,
      observationKeys: [],
      status: "clean",
      baselineRef: null,
      pinDrifts: [],
      metrics: null,
      acknowledgementReason: null,
      charterRef: null,
    },
    commands: [
      RecordObservation,
      AcknowledgeDrift,
      CharterMigration,
      ResolveDrift,
    ],
    decide: {
      RecordObservation: (state, command) => {
        const observationKey = observationKeyOf(
          command.source,
          command.observedAt
        );

        if (state.observationKeys.includes(observationKey)) {
          return [];
        }

        return [
          new ObservationRecorded({
            source: command.source,
            observedAt: command.observedAt,
            observationKey,
            baselineRef: command.baselineRef,
            pinDrifts: command.pinDrifts,
            metrics: command.metrics,
            drifting: hasActiveDrift(command.pinDrifts, command.metrics),
          }),
        ];
      },
      AcknowledgeDrift: (state, command) => {
        if (!state.observed) {
          return new UnobservedRepo();
        }

        if (
          state.status === "acknowledged" &&
          state.acknowledgementReason === command.reason
        ) {
          return [];
        }

        return [
          new DriftAcknowledged({
            reason: command.reason,
            acknowledgedAt: command.acknowledgedAt,
          }),
        ];
      },
      CharterMigration: (state, command) => {
        if (!state.observed) {
          return new UnobservedRepo();
        }

        if (
          state.status === "chartered" &&
          state.charterRef === command.charterRef
        ) {
          return [];
        }

        return [
          new MigrationChartered({
            targetRef: command.targetRef,
            charterRef: command.charterRef,
            charteredAt: command.charteredAt,
          }),
        ];
      },
      ResolveDrift: (state, command) => {
        if (!state.observed) {
          return new UnobservedRepo();
        }

        return state.status === "clean"
          ? []
          : [new DriftResolved({ resolvedAt: command.resolvedAt })];
      },
    },
    evolve: {
      ObservationRecorded: (state, event) => ({
        ...state,
        observed: true,
        observationKeys: [...state.observationKeys, event.observationKey],
        baselineRef: event.baselineRef,
        pinDrifts: event.pinDrifts,
        metrics: event.metrics,
        status: nextStatusForObservation(event.drifting, state.status),
      }),
      DriftAcknowledged: (state, event) => ({
        ...state,
        status: "acknowledged" as const,
        acknowledgementReason: event.reason,
      }),
      MigrationChartered: (state, event) => ({
        ...state,
        status: "chartered" as const,
        charterRef: event.charterRef,
      }),
      DriftResolved: (state) => ({
        ...state,
        status: "clean" as const,
        acknowledgementReason: null,
        charterRef: null,
      }),
    },
  },
  {
    description:
      "Authoritative event log of standards observations and operator drift decisions for one repository.",
  }
) {}
