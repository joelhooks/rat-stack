import type * as Domain from "@alchemy.run/domain";
import * as Context from "effect/Context";
import type * as DateTime from "effect/DateTime";
import type * as Effect from "effect/Effect";

import type { DriftAcknowledged } from "./drift-acknowledged.event.ts";
import type { DriftResolved } from "./drift-resolved.event.ts";
import type { DrillAlarmAcknowledged } from "./drill-alarm-acknowledged.event.ts";
import type { DrillResultRecorded } from "./drill-result-recorded.event.ts";
import type { InvalidStandardsInput } from "./invalid-standards-input.rejection.ts";
import type { MigrationChartered } from "./migration-chartered.event.ts";
import type { ObservationRecorded } from "./observation-recorded.event.ts";
import type { StandardsUnavailable } from "./standards-unavailable.rejection.ts";
import type { ChaosHealthEntry, FleetDriftEntry } from "./values.ts";

export type RepoStandardEvent =
  | ObservationRecorded
  | DriftAcknowledged
  | MigrationChartered
  | DriftResolved;

export type ChaosDrillEvent = DrillResultRecorded | DrillAlarmAcknowledged;

export interface RepoStandardIndexRow {
  readonly repo: string;
  readonly stream: string;
  readonly seq: number;
  readonly recordedAt: DateTime.Utc;
  readonly event: RepoStandardEvent;
}

export interface ChaosDrillIndexRow {
  readonly drillId: string;
  readonly stream: string;
  readonly seq: number;
  readonly recordedAt: DateTime.Utc;
  readonly event: ChaosDrillEvent;
}

export interface FleetDriftInput {
  readonly includeClean?: boolean | undefined;
}

export interface ChaosHealthInput {
  readonly alarmsOnly?: boolean | undefined;
}

export class StandardsStore extends Context.Service<
  StandardsStore,
  {
    readonly recordRepoEvents: (
      rows: readonly RepoStandardIndexRow[]
    ) => Effect.Effect<void, InvalidStandardsInput | StandardsUnavailable>;
    readonly quarantineRepoEvent: (
      row: RepoStandardIndexRow,
      reason: string
    ) => Effect.Effect<void, StandardsUnavailable>;
    readonly recordDrillEvents: (
      rows: readonly ChaosDrillIndexRow[]
    ) => Effect.Effect<void, InvalidStandardsInput | StandardsUnavailable>;
    readonly quarantineDrillEvent: (
      row: ChaosDrillIndexRow,
      reason: string
    ) => Effect.Effect<void, StandardsUnavailable>;
    readonly fleetDrift: (
      input: FleetDriftInput,
      page: Domain.Query.PageRequest
    ) => Effect.Effect<
      Domain.Query.Page<typeof FleetDriftEntry.Type>,
      StandardsUnavailable
    >;
    readonly chaosHealth: (
      input: ChaosHealthInput,
      page: Domain.Query.PageRequest
    ) => Effect.Effect<
      Domain.Query.Page<typeof ChaosHealthEntry.Type>,
      StandardsUnavailable
    >;
  }
>()("@rat-stack/standards/standards-store/StandardsStore") {}
