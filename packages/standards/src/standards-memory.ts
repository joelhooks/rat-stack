import type * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";

import { InvalidStandardsInput } from "./invalid-standards-input.rejection.ts";
import { StandardsStore } from "./standards-store.ts";
import type {
  ChaosDrillIndexRow,
  RepoStandardIndexRow,
} from "./standards-store.ts";
import { DrillId, nextStatusForObservation, RepoId } from "./values.ts";
import type { ChaosHealthEntry, FleetDriftEntry } from "./values.ts";

interface MemoryData {
  readonly repoRowsByPosition: ReadonlyMap<string, RepoStandardIndexRow>;
  readonly drillRowsByPosition: ReadonlyMap<string, ChaosDrillIndexRow>;
  readonly quarantinedRepo: readonly {
    readonly row: RepoStandardIndexRow;
    readonly reason: string;
  }[];
  readonly quarantinedDrill: readonly {
    readonly row: ChaosDrillIndexRow;
    readonly reason: string;
  }[];
}

const emptyData: MemoryData = {
  repoRowsByPosition: new Map(),
  drillRowsByPosition: new Map(),
  quarantinedRepo: [],
  quarantinedDrill: [],
};

const positionKey = (row: {
  readonly stream: string;
  readonly seq: number;
}): string => `${row.stream}:${String(row.seq)}`;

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
  const ordered = [...rows].toSorted((a, b) => a.seq - b.seq);
  const byRepo = new Map<string, typeof FleetDriftEntry.Type>();

  for (const row of ordered) {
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
  const ordered = [...rows].toSorted((a, b) => a.seq - b.seq);
  const byDrill = new Map<string, typeof ChaosHealthEntry.Type>();

  for (const row of ordered) {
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

export const makeStandardsMemory = Effect.gen(function* makeMemory() {
  const state = yield* Ref.make<MemoryData>(emptyData);

  const service = StandardsStore.of({
    recordRepoEvents: Effect.fn("StandardsMemory.recordRepoEvents")(
      function* recordRepoEvents(rows) {
        const current = yield* Ref.get(state);
        const next = new Map(current.repoRowsByPosition);

        for (const row of rows) {
          const key = positionKey(row);
          const existing = next.get(key);

          if (existing !== undefined) {
            if (JSON.stringify(existing.event) !== JSON.stringify(row.event)) {
              return yield* new InvalidStandardsInput({
                cause: `Conflicting repo event at ${key}`,
              });
            }

            continue;
          }

          next.set(key, row);
        }

        return yield* Ref.set(state, { ...current, repoRowsByPosition: next });
      }
    ),
    quarantineRepoEvent: Effect.fn("StandardsMemory.quarantineRepoEvent")(
      function* quarantineRepoEvent(row, reason) {
        yield* Ref.update(state, (current) => ({
          ...current,
          quarantinedRepo: [...current.quarantinedRepo, { row, reason }],
        }));
      }
    ),
    recordDrillEvents: Effect.fn("StandardsMemory.recordDrillEvents")(
      function* recordDrillEvents(rows) {
        const current = yield* Ref.get(state);
        const next = new Map(current.drillRowsByPosition);

        for (const row of rows) {
          const key = positionKey(row);
          const existing = next.get(key);

          if (existing !== undefined) {
            if (JSON.stringify(existing.event) !== JSON.stringify(row.event)) {
              return yield* new InvalidStandardsInput({
                cause: `Conflicting drill event at ${key}`,
              });
            }

            continue;
          }

          next.set(key, row);
        }

        return yield* Ref.set(state, { ...current, drillRowsByPosition: next });
      }
    ),
    quarantineDrillEvent: Effect.fn("StandardsMemory.quarantineDrillEvent")(
      function* quarantineDrillEvent(row, reason) {
        yield* Ref.update(state, (current) => ({
          ...current,
          quarantinedDrill: [...current.quarantinedDrill, { row, reason }],
        }));
      }
    ),
    fleetDrift: Effect.fn("StandardsMemory.fleetDrift")(
      function* fleetDrift(input, page) {
        const current = yield* Ref.get(state);
        const all = reduceFleetDrift([...current.repoRowsByPosition.values()]);

        const filtered =
          input.includeClean === true
            ? all
            : all.filter((entry) => entry.status !== "clean");

        return paginate(filtered, page);
      }
    ),
    chaosHealth: Effect.fn("StandardsMemory.chaosHealth")(
      function* chaosHealth(input, page) {
        const current = yield* Ref.get(state);

        const all = reduceChaosHealth([
          ...current.drillRowsByPosition.values(),
        ]);

        const filtered =
          input.alarmsOnly === true
            ? all.filter((entry) => entry.alarmActive)
            : all;

        return paginate(filtered, page);
      }
    ),
  });

  const wipe = Ref.set(state, emptyData);

  return { service, wipe };
});

export const StandardsMemory = Layer.effect(
  StandardsStore,
  makeStandardsMemory.pipe(Effect.map((memory) => memory.service))
);
