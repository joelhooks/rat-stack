import * as Schema from "effect/Schema";

export const NonNegativeInt = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0)
);

export const PositiveInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

export const RepoId = Schema.NonEmptyString.check(
  Schema.isPattern(/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/u)
).pipe(Schema.brand("RepoId"));

export const DrillRung = Schema.Literals([
  "replay-d1",
  "host-failover",
  "scheduled-chaos",
]);

export const DrillHost = Schema.Literals(["celld", "cloudflare", "memory"]);

export const DrillId = Schema.NonEmptyString.check(
  Schema.isPattern(
    /^[a-zA-Z0-9._-]+:(?<rung>replay-d1|host-failover|scheduled-chaos)$/u
  )
).pipe(Schema.brand("DrillId"));

export const PinDrift = Schema.Struct({
  packageName: Schema.NonEmptyString,
  actual: Schema.NonEmptyString,
  expected: Schema.NonEmptyString,
});

export const RepoMetrics = Schema.Struct({
  expiredLimitGuesses: NonNegativeInt,
  unregisteredLimits: NonNegativeInt,
  staleOpenPrs: NonNegativeInt,
  orphanedWorktrees: NonNegativeInt,
  inlineDiagnostics: NonNegativeInt,
});

export const DriftStatus = Schema.Literals([
  "clean",
  "drifting",
  "acknowledged",
  "chartered",
]);

export const FleetDriftEntry = Schema.Struct({
  repo: RepoId,
  status: DriftStatus,
  baselineRef: Schema.NonEmptyString,
  pinDrifts: Schema.Array(PinDrift),
  metrics: RepoMetrics,
  acknowledgementReason: Schema.NullOr(Schema.NonEmptyString),
  charterRef: Schema.NullOr(Schema.NonEmptyString),
  lastObservedAt: Schema.DateTimeUtcFromString,
});

export const ChaosHealthEntry = Schema.Struct({
  drillId: DrillId,
  rung: DrillRung,
  host: DrillHost,
  totalRuns: NonNegativeInt,
  consecutiveFailures: NonNegativeInt,
  latestRtoMs: NonNegativeInt,
  worstRtoMs: NonNegativeInt,
  budgetRtoMs: PositiveInt,
  alarmActive: Schema.Boolean,
  remediationRef: Schema.NullOr(Schema.NonEmptyString),
  lastObservedAt: Schema.DateTimeUtcFromString,
});

export const hasActiveDrift = (
  pinDrifts: readonly (typeof PinDrift.Type)[],
  metrics: typeof RepoMetrics.Type
): boolean =>
  pinDrifts.length > 0 ||
  metrics.expiredLimitGuesses > 0 ||
  metrics.unregisteredLimits > 0 ||
  metrics.staleOpenPrs > 0 ||
  metrics.orphanedWorktrees > 0;

export const nextStatusForObservation = (
  drifting: boolean,
  priorStatus: typeof DriftStatus.Type | undefined
): typeof DriftStatus.Type => {
  if (!drifting) {
    return "clean";
  }

  if (priorStatus === "chartered" || priorStatus === "acknowledged") {
    return priorStatus;
  }

  return "drifting";
};
