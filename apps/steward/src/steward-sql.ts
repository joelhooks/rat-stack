import type * as Domain from "@alchemy.run/domain";
import { DriftAcknowledged } from "@rat-stack/standards/drift-acknowledged.event";
import { DriftResolved } from "@rat-stack/standards/drift-resolved.event";
import { DrillAlarmAcknowledged } from "@rat-stack/standards/drill-alarm-acknowledged.event";
import { DrillResultRecorded } from "@rat-stack/standards/drill-result-recorded.event";
import { InvalidStandardsInput } from "@rat-stack/standards/invalid-standards-input.rejection";
import { MigrationChartered } from "@rat-stack/standards/migration-chartered.event";
import { ObservationRecorded } from "@rat-stack/standards/observation-recorded.event";
import { StandardsStore } from "@rat-stack/standards/standards-store";
import type {
  ChaosDrillIndexRow,
  RepoStandardIndexRow,
} from "@rat-stack/standards/standards-store";
import { StandardsUnavailable } from "@rat-stack/standards/standards-unavailable.rejection";
import {
  DrillId,
  nextStatusForObservation,
  RepoId,
} from "@rat-stack/standards/values";
import type {
  ChaosHealthEntry,
  FleetDriftEntry,
} from "@rat-stack/standards/values";
import { ChangeDecided } from "@rat-stack/vendor-watch/change-decided.event";
import { InvalidVendorWatchInput } from "@rat-stack/vendor-watch/invalid-vendor-watch-input.rejection";
import { SurfaceChanged } from "@rat-stack/vendor-watch/surface-changed.event";
import { SurfaceId } from "@rat-stack/vendor-watch/values";
import type { VendorChangeEntry } from "@rat-stack/vendor-watch/values";
import { VendorWatchStore } from "@rat-stack/vendor-watch/vendor-watch-store";
import type { VendorWatchIndexRow } from "@rat-stack/vendor-watch/vendor-watch-store";
import { VendorWatchUnavailable } from "@rat-stack/vendor-watch/vendor-watch-unavailable.rejection";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

export type SqlParameter = string | number | null;

export interface SqlStatement {
  readonly sql: string;
  readonly parameters: readonly SqlParameter[];
}

export const StewardSqlRow = Schema.Record(
  Schema.String,
  Schema.Union([Schema.String, Schema.Finite, Schema.Null])
);

export const StewardSqlRows = Schema.Array(StewardSqlRow);

export interface StewardSql {
  readonly query: (
    operation: string,
    statement: SqlStatement
  ) => Effect.Effect<
    readonly (typeof StewardSqlRow.Type)[],
    StandardsUnavailable
  >;
  readonly batch: (
    statements: readonly SqlStatement[]
  ) => Effect.Effect<void, InvalidStandardsInput | StandardsUnavailable>;
}

const RepoEventUnion = Schema.Union([
  ObservationRecorded,
  DriftAcknowledged,
  MigrationChartered,
  DriftResolved,
]);

const DrillEventUnion = Schema.Union([
  DrillResultRecorded,
  DrillAlarmAcknowledged,
]);

const VendorEventUnion = Schema.Union([SurfaceChanged, ChangeDecided]);

const StoredRepoRow = Schema.Struct({
  repo: Schema.NonEmptyString,
  stream: Schema.NonEmptyString,
  seq: Schema.Finite,
  recorded_at: Schema.Finite,
  event_json: Schema.NonEmptyString,
});

const StoredDrillRow = Schema.Struct({
  drill_id: Schema.NonEmptyString,
  stream: Schema.NonEmptyString,
  seq: Schema.Finite,
  recorded_at: Schema.Finite,
  event_json: Schema.NonEmptyString,
});

const StoredVendorRow = Schema.Struct({
  surface_id: Schema.NonEmptyString,
  stream: Schema.NonEmptyString,
  seq: Schema.Finite,
  recorded_at: Schema.Finite,
  event_json: Schema.NonEmptyString,
});

const RepoEventJson = Schema.fromJsonString(RepoEventUnion);

const DrillEventJson = Schema.fromJsonString(DrillEventUnion);

const VendorEventJson = Schema.fromJsonString(VendorEventUnion);

const encodeRepoEvent = Schema.encodeEffect(RepoEventJson);

const decodeRepoEvent = Schema.decodeUnknownEffect(RepoEventJson);

const encodeDrillEvent = Schema.encodeEffect(DrillEventJson);

const decodeDrillEvent = Schema.decodeUnknownEffect(DrillEventJson);

const encodeVendorEvent = Schema.encodeEffect(VendorEventJson);

const decodeVendorEvent = Schema.decodeUnknownEffect(VendorEventJson);

const positionId = (stream: string, seq: number): string =>
  `${stream}:${String(seq)}`;

export const stewardWriteFailure = (cause: Cause.Cause<unknown>) => {
  const text = Cause.pretty(cause);

  return text.includes("Divergent steward") ||
    text.includes("SQLITE_CONSTRAINT") ||
    text.includes("SQLITE_TOOBIG") ||
    text.includes("CHECK constraint")
    ? new InvalidStandardsInput({ cause })
    : new StandardsUnavailable({ operation: "batch", cause });
};

const paginate = <A>(
  items: readonly A[],
  page: Domain.Query.PageRequest
): Domain.Query.Page<A> => {
  const offset = page.after === undefined ? 0 : Math.trunc(Number(page.after));

  const safeOffset = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;

  const limit = Math.min(200, Math.max(1, page.take));
  const entries = items.slice(safeOffset, safeOffset + limit);
  const nextOffset = safeOffset + entries.length;

  return {
    entries,
    cursor: nextOffset < items.length ? String(nextOffset) : null,
  };
};

const reduceFleetDrift = (
  rows: readonly RepoStandardIndexRow[]
): readonly (typeof FleetDriftEntry.Type)[] => {
  const byRepo = new Map<string, typeof FleetDriftEntry.Type>();

  for (const row of rows) {
    const { event } = row;
    const prior = byRepo.get(row.repo);

    if (Predicate.isTagged(event, "ObservationRecorded")) {
      byRepo.set(row.repo, {
        repo: RepoId.make(row.repo),
        status: nextStatusForObservation(event.drifting, prior?.status),
        baselineRef: event.baselineRef,
        pinDrifts: event.pinDrifts,
        metrics: event.metrics,
        acknowledgementReason: prior?.acknowledgementReason ?? null,
        charterRef: prior?.charterRef ?? null,
        lastObservedAt: event.observedAt,
      });
    } else if (
      Predicate.isTagged(event, "DriftAcknowledged") &&
      prior !== undefined
    ) {
      byRepo.set(row.repo, {
        ...prior,
        status: "acknowledged",
        acknowledgementReason: event.reason,
      });
    } else if (
      Predicate.isTagged(event, "MigrationChartered") &&
      prior !== undefined
    ) {
      byRepo.set(row.repo, {
        ...prior,
        status: "chartered",
        charterRef: event.charterRef,
      });
    } else if (
      Predicate.isTagged(event, "DriftResolved") &&
      prior !== undefined
    ) {
      byRepo.set(row.repo, {
        ...prior,
        status: "clean",
        acknowledgementReason: null,
        charterRef: null,
      });
    }
  }

  return [...byRepo.values()].toSorted(
    (a, b) =>
      DateTime.toEpochMillis(b.lastObservedAt) -
      DateTime.toEpochMillis(a.lastObservedAt)
  );
};

const reduceChaosHealth = (
  rows: readonly ChaosDrillIndexRow[]
): readonly (typeof ChaosHealthEntry.Type)[] => {
  const byDrill = new Map<string, typeof ChaosHealthEntry.Type>();

  for (const row of rows) {
    const { event } = row;
    const prior = byDrill.get(row.drillId);

    if (Predicate.isTagged(event, "DrillResultRecorded")) {
      const priorTotal = prior?.totalRuns ?? 0;
      const priorConsecutive = prior?.consecutiveFailures ?? 0;
      const priorWorst = prior?.worstRtoMs ?? 0;

      byDrill.set(row.drillId, {
        drillId: DrillId.make(row.drillId),
        rung: event.rung,
        host: event.host,
        totalRuns: priorTotal + 1,
        consecutiveFailures: event.passed ? 0 : priorConsecutive + 1,
        latestRtoMs: event.measuredRtoMs,
        worstRtoMs: Math.max(priorWorst, event.measuredRtoMs),
        budgetRtoMs: event.budgetRtoMs,
        alarmActive: !event.passed,
        remediationRef: event.passed ? null : (prior?.remediationRef ?? null),
        lastObservedAt: event.observedAt,
      });
    } else if (
      Predicate.isTagged(event, "DrillAlarmAcknowledged") &&
      prior !== undefined
    ) {
      byDrill.set(row.drillId, {
        ...prior,
        alarmActive: false,
        remediationRef: event.remediationRef,
      });
    }
  }

  return [...byDrill.values()].toSorted(
    (a, b) =>
      DateTime.toEpochMillis(b.lastObservedAt) -
      DateTime.toEpochMillis(a.lastObservedAt)
  );
};

const reduceVendorChanges = (
  rows: readonly VendorWatchIndexRow[]
): readonly (typeof VendorChangeEntry.Type)[] => {
  const byChangeKey = new Map<string, typeof VendorChangeEntry.Type>();

  for (const row of rows) {
    const { event } = row;

    if (Predicate.isTagged(event, "SurfaceChanged")) {
      const key = `${row.surfaceId}#${event.contentSha256}`;

      byChangeKey.set(key, {
        surfaceId: SurfaceId.make(row.surfaceId),
        kind: event.kind,
        sourceUrl: event.sourceUrl,
        previousSha256: event.previousSha256,
        contentSha256: event.contentSha256,
        diff: event.diff,
        decision: "pending",
        decisionReason: null,
        targetDesk: null,
        observedAt: event.observedAt,
      });
    } else if (Predicate.isTagged(event, "ChangeDecided")) {
      const key = `${row.surfaceId}#${event.contentSha256}`;
      const prior = byChangeKey.get(key);

      if (prior !== undefined) {
        byChangeKey.set(key, {
          ...prior,
          decision: event.decision,
          decisionReason: event.reason,
          targetDesk: event.targetDesk,
        });
      }
    }
  }

  return [...byChangeKey.values()].toSorted(
    (a, b) =>
      DateTime.toEpochMillis(b.observedAt) -
      DateTime.toEpochMillis(a.observedAt)
  );
};

export const wipeStewardIndexStatements: readonly SqlStatement[] = [
  { sql: "DELETE FROM steward_repo_events", parameters: [] },
  { sql: "DELETE FROM steward_repo_quarantine", parameters: [] },
  { sql: "DELETE FROM steward_drill_events", parameters: [] },
  { sql: "DELETE FROM steward_drill_quarantine", parameters: [] },
  { sql: "DELETE FROM steward_vendor_events", parameters: [] },
  { sql: "DELETE FROM steward_vendor_quarantine", parameters: [] },
];

export const makeStewardStores = (driver: StewardSql) => {
  const standardsStore = StandardsStore.of({
    recordRepoEvents: Effect.fn("StewardSql.recordRepoEvents")(
      function* recordRepoEvents(rows) {
        if (rows.length === 0) {
          return;
        }

        const statements: SqlStatement[] = [];

        for (const row of rows) {
          const eventJson = yield* encodeRepoEvent(row.event).pipe(
            Effect.mapError((cause) => new InvalidStandardsInput({ cause }))
          );

          statements.push({
            sql: "INSERT OR IGNORE INTO steward_repo_events (id, repo, stream, seq, recorded_at, event_json) VALUES (?, ?, ?, ?, ?, ?)",
            parameters: [
              positionId(row.stream, row.seq),
              row.repo,
              row.stream,
              row.seq,
              DateTime.toEpochMillis(row.recordedAt),
              eventJson,
            ],
          });
        }

        yield* driver.batch(statements);
      }
    ),
    quarantineRepoEvent: Effect.fn("StewardSql.quarantineRepoEvent")(
      function* quarantineRepoEvent(row, reason) {
        yield* driver
          .batch([
            {
              sql: "INSERT OR REPLACE INTO steward_repo_quarantine (id, stream, seq, reason) VALUES (?, ?, ?, ?)",
              parameters: [
                positionId(row.stream, row.seq),
                row.stream,
                row.seq,
                reason,
              ],
            },
          ])
          .pipe(
            Effect.catchTag("InvalidStandardsInput", (cause) =>
              Effect.fail(
                new StandardsUnavailable({
                  operation: "quarantineRepoEvent",
                  cause,
                })
              )
            )
          );
      }
    ),
    recordDrillEvents: Effect.fn("StewardSql.recordDrillEvents")(
      function* recordDrillEvents(rows) {
        if (rows.length === 0) {
          return;
        }

        const statements: SqlStatement[] = [];

        for (const row of rows) {
          const eventJson = yield* encodeDrillEvent(row.event).pipe(
            Effect.mapError((cause) => new InvalidStandardsInput({ cause }))
          );

          statements.push({
            sql: "INSERT OR IGNORE INTO steward_drill_events (id, drill_id, stream, seq, recorded_at, event_json) VALUES (?, ?, ?, ?, ?, ?)",
            parameters: [
              positionId(row.stream, row.seq),
              row.drillId,
              row.stream,
              row.seq,
              DateTime.toEpochMillis(row.recordedAt),
              eventJson,
            ],
          });
        }

        yield* driver.batch(statements);
      }
    ),
    quarantineDrillEvent: Effect.fn("StewardSql.quarantineDrillEvent")(
      function* quarantineDrillEvent(row, reason) {
        yield* driver
          .batch([
            {
              sql: "INSERT OR REPLACE INTO steward_drill_quarantine (id, stream, seq, reason) VALUES (?, ?, ?, ?)",
              parameters: [
                positionId(row.stream, row.seq),
                row.stream,
                row.seq,
                reason,
              ],
            },
          ])
          .pipe(
            Effect.catchTag("InvalidStandardsInput", (cause) =>
              Effect.fail(
                new StandardsUnavailable({
                  operation: "quarantineDrillEvent",
                  cause,
                })
              )
            )
          );
      }
    ),
    fleetDrift: Effect.fn("StewardSql.fleetDrift")(
      function* fleetDrift(input, page) {
        const rawRows = yield* driver.query("fleetDrift", {
          sql: "SELECT repo, stream, seq, recorded_at, event_json FROM steward_repo_events ORDER BY seq ASC, id ASC",
          parameters: [],
        });

        const decodedRows: RepoStandardIndexRow[] = [];

        for (const raw of rawRows) {
          const stored = yield* Schema.decodeUnknownEffect(StoredRepoRow)(
            raw
          ).pipe(
            Effect.mapError(
              (cause) =>
                new StandardsUnavailable({ operation: "fleetDrift", cause })
            )
          );

          const event = yield* decodeRepoEvent(stored.event_json).pipe(
            Effect.mapError(
              (cause) =>
                new StandardsUnavailable({ operation: "fleetDrift", cause })
            )
          );

          decodedRows.push({
            repo: stored.repo,
            stream: stored.stream,
            seq: stored.seq,
            recordedAt: DateTime.makeUnsafe(stored.recorded_at),
            event,
          });
        }

        const all = reduceFleetDrift(decodedRows);

        const filtered =
          input.includeClean === true
            ? all
            : all.filter((entry) => entry.status !== "clean");

        return paginate(filtered, page);
      }
    ),
    chaosHealth: Effect.fn("StewardSql.chaosHealth")(
      function* chaosHealth(input, page) {
        const rawRows = yield* driver.query("chaosHealth", {
          sql: "SELECT drill_id, stream, seq, recorded_at, event_json FROM steward_drill_events ORDER BY seq ASC, id ASC",
          parameters: [],
        });

        const decodedRows: ChaosDrillIndexRow[] = [];

        for (const raw of rawRows) {
          const stored = yield* Schema.decodeUnknownEffect(StoredDrillRow)(
            raw
          ).pipe(
            Effect.mapError(
              (cause) =>
                new StandardsUnavailable({ operation: "chaosHealth", cause })
            )
          );

          const event = yield* decodeDrillEvent(stored.event_json).pipe(
            Effect.mapError(
              (cause) =>
                new StandardsUnavailable({ operation: "chaosHealth", cause })
            )
          );

          decodedRows.push({
            drillId: stored.drill_id,
            stream: stored.stream,
            seq: stored.seq,
            recordedAt: DateTime.makeUnsafe(stored.recorded_at),
            event,
          });
        }

        const all = reduceChaosHealth(decodedRows);

        const filtered =
          input.alarmsOnly === true
            ? all.filter((entry) => entry.alarmActive)
            : all;

        return paginate(filtered, page);
      }
    ),
  });

  const vendorWatchStore = VendorWatchStore.of({
    record: Effect.fn("StewardSql.recordVendorEvents")(
      function* recordVendorEvents(rows) {
        if (rows.length === 0) {
          return;
        }

        const statements: SqlStatement[] = [];

        for (const row of rows) {
          const eventJson = yield* encodeVendorEvent(row.event).pipe(
            Effect.mapError((cause) => new InvalidVendorWatchInput({ cause }))
          );

          statements.push({
            sql: "INSERT OR IGNORE INTO steward_vendor_events (id, surface_id, stream, seq, recorded_at, event_json) VALUES (?, ?, ?, ?, ?, ?)",
            parameters: [
              positionId(row.stream, row.seq),
              row.surfaceId,
              row.stream,
              row.seq,
              DateTime.toEpochMillis(row.recordedAt),
              eventJson,
            ],
          });
        }

        yield* driver.batch(statements).pipe(
          Effect.catchTags({
            InvalidStandardsInput: (failure) =>
              Effect.fail(
                new InvalidVendorWatchInput({ cause: failure.cause })
              ),
            StandardsUnavailable: (failure) =>
              Effect.fail(
                new VendorWatchUnavailable({
                  operation: failure.operation,
                  cause: failure.cause,
                })
              ),
          })
        );
      }
    ),
    quarantine: Effect.fn("StewardSql.quarantineVendorEvent")(
      function* quarantineVendorEvent(row, reason) {
        yield* driver
          .batch([
            {
              sql: "INSERT OR REPLACE INTO steward_vendor_quarantine (id, stream, seq, reason) VALUES (?, ?, ?, ?)",
              parameters: [
                positionId(row.stream, row.seq),
                row.stream,
                row.seq,
                reason,
              ],
            },
          ])
          .pipe(
            Effect.catchTags({
              InvalidStandardsInput: (failure) =>
                Effect.fail(
                  new VendorWatchUnavailable({
                    operation: "quarantine",
                    cause: failure.cause,
                  })
                ),
              StandardsUnavailable: (failure) =>
                Effect.fail(
                  new VendorWatchUnavailable({
                    operation: "quarantine",
                    cause: failure.cause,
                  })
                ),
            })
          );
      }
    ),
    changes: Effect.fn("StewardSql.vendorChanges")(
      function* vendorChanges(input, page) {
        const rawRows = yield* driver
          .query("changes", {
            sql: "SELECT surface_id, stream, seq, recorded_at, event_json FROM steward_vendor_events ORDER BY seq ASC, id ASC",
            parameters: [],
          })
          .pipe(
            Effect.mapError(
              (failure) =>
                new VendorWatchUnavailable({
                  operation: "changes",
                  cause: failure.cause,
                })
            )
          );

        const decodedRows: VendorWatchIndexRow[] = [];

        for (const raw of rawRows) {
          const stored = yield* Schema.decodeUnknownEffect(StoredVendorRow)(
            raw
          ).pipe(
            Effect.mapError(
              (cause) =>
                new VendorWatchUnavailable({ operation: "changes", cause })
            )
          );

          const event = yield* decodeVendorEvent(stored.event_json).pipe(
            Effect.mapError(
              (cause) =>
                new VendorWatchUnavailable({ operation: "changes", cause })
            )
          );

          decodedRows.push({
            surfaceId: stored.surface_id,
            stream: stored.stream,
            seq: stored.seq,
            recordedAt: DateTime.makeUnsafe(stored.recorded_at),
            event,
          });
        }

        const all = reduceVendorChanges(decodedRows);

        const filtered =
          input.pendingOnly === true
            ? all.filter((entry) => entry.decision === "pending")
            : all;

        return paginate(filtered, page);
      }
    ),
  });

  return { standardsStore, vendorWatchStore };
};

export const stewardSqlLayer = <R>(
  makeDriver: Effect.Effect<StewardSql, never, R>
) =>
  Layer.effectContext(
    Effect.gen(function* buildStewardStores() {
      const driver = yield* makeDriver;
      const { standardsStore, vendorWatchStore } = makeStewardStores(driver);

      return Context.make(StandardsStore, standardsStore).pipe(
        Context.add(VendorWatchStore, vendorWatchStore)
      );
    })
  );
