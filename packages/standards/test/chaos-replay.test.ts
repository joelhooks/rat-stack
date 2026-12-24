import * as InMemory from "@alchemy.run/domain/InMemory";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import { ChaosDrillIndex } from "../src/chaos-drill-index.projection.ts";
import { ChaosDrill } from "../src/chaos-drill.aggregate.ts";
import { Operator } from "../src/operator.context.ts";
import { RecordDrillResult } from "../src/record-drill-result.command.ts";
import { RecordObservation } from "../src/record-observation.command.ts";
import { RepoStandard } from "../src/repo-standard.aggregate.ts";
import { StandardsIndex } from "../src/standards-index.projection.ts";
import { makeStandardsMemory } from "../src/standards-memory.ts";
import { StandardsStore } from "../src/standards-store.ts";
import type { RepoStandardIndexRow } from "../src/standards-store.ts";
import { Standards, StandardsHandlers } from "../src/standards.model.ts";
import { DrillId, RepoId } from "../src/values.ts";

const repoA = RepoId.make("acme/web-app");

const repoB = RepoId.make("acme/api-worker");

const drillId = DrillId.make("steward:replay-d1");

const t0 = DateTime.makeUnsafe("2026-12-21T16:00:00.000Z");

const t1 = DateTime.makeUnsafe("2026-12-21T16:05:00.000Z");

it.live(
  "Rung 1 chaos drill: wipes the replaceable standards index, replays to 100% parity, and records measured RTO into ChaosDrill",
  () =>
    Effect.gen(function* runStandardsReplay() {
      const platform = InMemory.make({ manual: true });
      const memory = yield* makeStandardsMemory;

      const recordedRepoLog = yield* Ref.make<readonly RepoStandardIndexRow[]>(
        []
      );

      const capturingStore = Layer.succeed(
        StandardsStore,
        StandardsStore.of({
          ...memory.service,
          recordRepoEvents: Effect.fn("ChaosStandardsStore.recordRepoEvents")(
            function* recordRepoEvents(rows) {
              yield* memory.service.recordRepoEvents(rows);
              yield* Ref.update(recordedRepoLog, (all) => [...all, ...rows]);
            }
          ),
        })
      );

      const world = Standards.layer(StandardsHandlers).pipe(
        Layer.provide(Layer.mergeAll(platform.layer, capturingStore))
      );

      yield* Effect.gen(function* wipeAndReplay() {
        const repos = yield* RepoStandard;
        const drills = yield* ChaosDrill;

        yield* repos.send(
          repoA,
          new RecordObservation({
            source: "ci-scan",
            observedAt: t0,
            baselineRef: "rat-stack@main",
            pinDrifts: [
              {
                packageName: "effect",
                actual: "4.1.0",
                expected: "4.2.2",
              },
            ],
            metrics: {
              expiredLimitGuesses: 2,
              unregisteredLimits: 1,
              staleOpenPrs: 0,
              orphanedWorktrees: 0,
              inlineDiagnostics: 0,
            },
          })
        );

        const second = yield* repos.send(
          repoB,
          new RecordObservation({
            source: "ci-scan",
            observedAt: t0,
            baselineRef: "rat-stack@main",
            pinDrifts: [],
            metrics: {
              expiredLimitGuesses: 0,
              unregisteredLimits: 0,
              staleOpenPrs: 0,
              orphanedWorktrees: 0,
              inlineDiagnostics: 0,
            },
          })
        );

        yield* platform.control.drain;
        yield* StandardsIndex.caughtUp(second);

        const beforeWipe = yield* memory.service.fleetDrift(
          { includeClean: true },
          { take: 20, after: undefined }
        );

        expect(beforeWipe.entries).toHaveLength(2);

        const authoritativeRows = yield* Ref.get(recordedRepoLog);
        const startMs = yield* Clock.currentTimeMillis;

        yield* memory.wipe;

        expect(
          (yield* memory.service.fleetDrift(
            { includeClean: true },
            { take: 20, after: undefined }
          )).entries
        ).toHaveLength(0);

        yield* memory.service.recordRepoEvents(authoritativeRows);

        const endMs = yield* Clock.currentTimeMillis;
        const measuredRtoMs = Math.max(0, endMs - startMs);

        expect(
          (yield* memory.service.fleetDrift(
            { includeClean: true },
            { take: 20, after: undefined }
          )).entries
        ).toEqual(beforeWipe.entries);

        const drillReceipt = yield* drills.send(
          drillId,
          new RecordDrillResult({
            drillRunId: "ci-rung1-001",
            rung: "replay-d1",
            host: "memory",
            measuredRtoMs,
            budgetRtoMs: 5000,
            eventsReplayed: authoritativeRows.length,
            lostEvents: 0,
            observedAt: t1,
          })
        );

        yield* platform.control.drain;
        yield* ChaosDrillIndex.caughtUp(drillReceipt);

        const health = yield* memory.service.chaosHealth(
          { alarmsOnly: false },
          { take: 10, after: undefined }
        );

        expect(health.entries).toHaveLength(1);
        expect(health.entries[0]?.alarmActive).toBe(false);
        expect(health.entries[0]?.totalRuns).toBe(1);
      }).pipe(
        Effect.provide(world),
        Effect.provideService(Operator, { authenticated: true })
      );
    }).pipe(Effect.scoped)
);
