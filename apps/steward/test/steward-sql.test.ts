import { expect, it } from "@effect/vitest";
import { DrillResultRecorded } from "@rat-stack/standards/drill-result-recorded.event";
import { ObservationRecorded } from "@rat-stack/standards/observation-recorded.event";
import { SurfaceChanged } from "@rat-stack/vendor-watch/surface-changed.event";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { sqliteStewardFixture } from "./sqlite-steward.ts";

const t0 = DateTime.makeUnsafe("2026-12-21T16:00:00.000Z");

const t1 = DateTime.makeUnsafe("2026-12-21T17:00:00.000Z");

it.effect(
  "persists repo, drill, and vendor events idempotently, rejects divergent replays, and survives Rung 1 SQLite wipe-and-replay",
  () =>
    Effect.gen(function* runSqlSuite() {
      const { standardsStore, vendorWatchStore, wipe } =
        yield* sqliteStewardFixture;

      const repoRow = {
        repo: "acme/web-app",
        stream: "RepoStandard/acme/web-app",
        seq: 1,
        recordedAt: t0,
        event: new ObservationRecorded({
          source: "ci-scan",
          observedAt: t0,
          observationKey: "7:ci-scan:2026-12-21",
          baselineRef: "rat-stack@main",
          pinDrifts: [
            {
              packageName: "effect",
              actual: "4.1.0",
              expected: "4.2.0",
            },
          ],
          metrics: {
            expiredLimitGuesses: 1,
            unregisteredLimits: 0,
            staleOpenPrs: 0,
            orphanedWorktrees: 0,
            inlineDiagnostics: 0,
          },
          drifting: true,
        }),
      };

      const drillRow = {
        drillId: "steward:replay-d1",
        stream: "ChaosDrill/steward:replay-d1",
        seq: 1,
        recordedAt: t0,
        event: new DrillResultRecorded({
          drillRunId: "sql-rung1-001",
          rung: "replay-d1",
          host: "celld",
          measuredRtoMs: 42,
          budgetRtoMs: 5000,
          eventsReplayed: 2,
          lostEvents: 0,
          passed: true,
          observedAt: t0,
        }),
      };

      const vendorRow = {
        surfaceId: "acme-mail:openapi",
        stream: "VendorSurface/acme-mail:openapi",
        seq: 1,
        recordedAt: t0,
        event: new SurfaceChanged({
          kind: "openapi",
          sourceUrl: "https://api.acme-mail.example/openapi.json",
          previousSha256: null,
          contentSha256: "sha256-v1",
          entries: [{ key: "POST /v1/emails/bulk", signature: "v1->202" }],
          diff: {
            added: ["POST /v1/emails/bulk"],
            modified: [],
            removed: [],
          },
          observedAt: t0,
        }),
      };

      yield* standardsStore.recordRepoEvents([repoRow]);
      yield* standardsStore.recordRepoEvents([repoRow]);
      yield* standardsStore.recordDrillEvents([drillRow]);
      yield* vendorWatchStore.record([vendorRow]);

      const divergentExit = yield* Effect.exit(
        standardsStore.recordRepoEvents([
          {
            ...repoRow,
            event: new ObservationRecorded({
              source: "ci-scan",
              observedAt: t1,
              observationKey: "7:ci-scan:2026-12-21",
              baselineRef: "rat-stack@divergent",
              pinDrifts: [],
              metrics: {
                expiredLimitGuesses: 0,
                unregisteredLimits: 0,
                staleOpenPrs: 0,
                orphanedWorktrees: 0,
                inlineDiagnostics: 0,
              },
              drifting: false,
            }),
          },
        ])
      );

      expect(Exit.isFailure(divergentExit)).toBe(true);

      const driftBefore = yield* standardsStore.fleetDrift(
        { includeClean: true },
        { take: 20, after: undefined }
      );

      const healthBefore = yield* standardsStore.chaosHealth(
        { alarmsOnly: false },
        { take: 20, after: undefined }
      );

      const vendorBefore = yield* vendorWatchStore.changes(
        {},
        { take: 20, after: undefined }
      );

      expect(driftBefore.entries).toHaveLength(1);
      expect(healthBefore.entries).toHaveLength(1);
      expect(vendorBefore.entries).toHaveLength(1);

      yield* wipe;

      expect(
        (yield* standardsStore.fleetDrift(
          { includeClean: true },
          { take: 20, after: undefined }
        )).entries
      ).toHaveLength(0);

      expect(
        (yield* vendorWatchStore.changes({}, { take: 20, after: undefined }))
          .entries
      ).toHaveLength(0);

      yield* standardsStore.recordRepoEvents([repoRow]);
      yield* standardsStore.recordDrillEvents([drillRow]);
      yield* vendorWatchStore.record([vendorRow]);

      expect(
        (yield* standardsStore.fleetDrift(
          { includeClean: true },
          { take: 20, after: undefined }
        )).entries
      ).toEqual(driftBefore.entries);

      expect(
        (yield* standardsStore.chaosHealth(
          { alarmsOnly: false },
          { take: 20, after: undefined }
        )).entries
      ).toEqual(healthBefore.entries);

      expect(
        (yield* vendorWatchStore.changes({}, { take: 20, after: undefined }))
          .entries
      ).toEqual(vendorBefore.entries);
    }).pipe(Effect.scoped)
);
