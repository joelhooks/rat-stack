import { Story } from "@alchemy.run/domain/Story";
import { it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";

import { AcknowledgeDrift } from "../src/acknowledge-drift.command.ts";
import { AcknowledgeDrillAlarm } from "../src/acknowledge-drill-alarm.command.ts";
import { ChaosDrill } from "../src/chaos-drill.aggregate.ts";
import { ChaosHealth } from "../src/chaos-health.query.ts";
import { CharterMigration } from "../src/charter-migration.command.ts";
import { DriftAcknowledged } from "../src/drift-acknowledged.event.ts";
import { DriftResolved } from "../src/drift-resolved.event.ts";
import { DrillAlarmAcknowledged } from "../src/drill-alarm-acknowledged.event.ts";
import { DrillResultRecorded } from "../src/drill-result-recorded.event.ts";
import { FleetDrift } from "../src/fleet-drift.query.ts";
import { MigrationChartered } from "../src/migration-chartered.event.ts";
import { NoActiveDrillAlarm } from "../src/no-active-drill-alarm.rejection.ts";
import { ObservationRecorded } from "../src/observation-recorded.event.ts";
import { Operator } from "../src/operator.context.ts";
import { RecordDrillResult } from "../src/record-drill-result.command.ts";
import { RecordObservation } from "../src/record-observation.command.ts";
import { RepoStandard } from "../src/repo-standard.aggregate.ts";
import { ResolveDrift } from "../src/resolve-drift.command.ts";
import { StandardsMemory } from "../src/standards-memory.ts";
import { Standards, StandardsHandlers } from "../src/standards.model.ts";
import { Unauthorized } from "../src/unauthorized.rejection.ts";
import { UnobservedRepo } from "../src/unobserved-repo.rejection.ts";
import { DrillId, RepoId } from "../src/values.ts";

const story = Story.make(Standards, {
  layer: StandardsHandlers.pipe(Layer.provide(StandardsMemory)),
});

const expectEvents = Story.then;

const repo = RepoStandard.ref(RepoId.make("acme/web-app"));

const unobserved = RepoStandard.ref(RepoId.make("acme/unobserved"));

const drill = ChaosDrill.ref(DrillId.make("steward:replay-d1"));

const t0 = DateTime.makeUnsafe("2026-12-21T16:00:00.000Z");

const t1 = DateTime.makeUnsafe("2026-12-21T17:00:00.000Z");

const t2 = DateTime.makeUnsafe("2026-12-22T16:00:00.000Z");

const driftingObservation = new RecordObservation({
  source: "ci-scan",
  observedAt: t0,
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
    staleOpenPrs: 2,
    orphanedWorktrees: 0,
    inlineDiagnostics: 0,
  },
});

it.effect(
  "tracks RepoStandard observations idempotently through acknowledgement, chartering, and resolution",
  () =>
    story(
      Story.provide(Operator, { authenticated: true }),
      Story.when(
        unobserved,
        new AcknowledgeDrift({
          reason: "cannot acknowledge unknown repo",
          acknowledgedAt: t0,
        })
      ),
      Story.rejected(new UnobservedRepo()),
      Story.when(repo, driftingObservation),
      expectEvents(
        repo,
        new ObservationRecorded({
          source: "ci-scan",
          observedAt: t0,
          observationKey: "7:ci-scan:2026-12-21",
          baselineRef: "rat-stack@main",
          pinDrifts: driftingObservation.pinDrifts,
          metrics: driftingObservation.metrics,
          drifting: true,
        })
      ),
      Story.when(repo, driftingObservation),
      expectEvents(repo),
      Story.when(
        repo,
        new AcknowledgeDrift({
          reason: "waiting on quarterly runtime upgrade window",
          acknowledgedAt: t1,
        })
      ),
      expectEvents(
        repo,
        new DriftAcknowledged({
          reason: "waiting on quarterly runtime upgrade window",
          acknowledgedAt: t1,
        })
      ),
      Story.query(FleetDrift, {}, [
        {
          repo: repo.id,
          status: "acknowledged",
          acknowledgementReason: "waiting on quarterly runtime upgrade window",
        },
      ]),
      Story.when(
        repo,
        new CharterMigration({
          targetRef: "rat-stack@main",
          charterRef: "acme/web-app#42",
          charteredAt: t1,
        })
      ),
      expectEvents(
        repo,
        new MigrationChartered({
          targetRef: "rat-stack@main",
          charterRef: "acme/web-app#42",
          charteredAt: t1,
        })
      ),
      Story.when(repo, new ResolveDrift({ resolvedAt: t2 })),
      expectEvents(repo, new DriftResolved({ resolvedAt: t2 })),
      Story.query(FleetDrift, {}, []),
      Story.query(FleetDrift, { includeClean: true }, [
        {
          repo: repo.id,
          status: "clean",
        },
      ])
    )
);

it.effect(
  "alarms on chaos RTO regression or lost events and clears only on acknowledgement or clean pass",
  () =>
    story(
      Story.provide(Operator, { authenticated: true }),
      Story.when(
        drill,
        new AcknowledgeDrillAlarm({
          remediationRef: "acme/ops#1",
          acknowledgedAt: t0,
        })
      ),
      Story.rejected(new NoActiveDrillAlarm()),
      Story.when(
        drill,
        new RecordDrillResult({
          drillRunId: "run-001",
          rung: "replay-d1",
          host: "celld",
          measuredRtoMs: 7400,
          budgetRtoMs: 5000,
          eventsReplayed: 120,
          lostEvents: 0,
          observedAt: t0,
        })
      ),
      expectEvents(
        drill,
        new DrillResultRecorded({
          drillRunId: "run-001",
          rung: "replay-d1",
          host: "celld",
          measuredRtoMs: 7400,
          budgetRtoMs: 5000,
          eventsReplayed: 120,
          lostEvents: 0,
          passed: false,
          observedAt: t0,
        })
      ),
      Story.query(ChaosHealth, { alarmsOnly: true }, [
        {
          drillId: drill.id,
          alarmActive: true,
          consecutiveFailures: 1,
          worstRtoMs: 7400,
        },
      ]),
      Story.when(
        drill,
        new AcknowledgeDrillAlarm({
          remediationRef: "acme/ops#12",
          acknowledgedAt: t1,
        })
      ),
      expectEvents(
        drill,
        new DrillAlarmAcknowledged({
          remediationRef: "acme/ops#12",
          acknowledgedAt: t1,
        })
      ),
      Story.query(ChaosHealth, { alarmsOnly: true }, []),
      Story.query(ChaosHealth, {}, [
        {
          drillId: drill.id,
          alarmActive: false,
          remediationRef: "acme/ops#12",
        },
      ])
    )
);

it.effect(
  "refuses FleetDrift and ChaosHealth without an authenticated operator",
  () =>
    story(
      Story.query(FleetDrift, {}),
      Story.rejected(new Unauthorized()),
      Story.query(ChaosHealth, {}),
      Story.rejected(new Unauthorized())
    )
);
