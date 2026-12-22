# `@rat-stack/standards`

Pure `@alchemy.run/domain` + `effect` model for repository standards parity and chaos-recovery RTO verification. Zero runtime or vendor lock-in.

## Model

- **`RepoStandard` aggregate:** Tracks repository observations (`RecordObservation`, idempotent by `(source, UTC day)`) for package pin drifts, expired or unregistered limits, stale open PRs, orphaned worktrees, and inline diagnostics, plus explicit operator decisions (`AcknowledgeDrift`, `CharterMigration`, `ResolveDrift`). Alarms on drift without forcing migrations.
- **`ChaosDrill` aggregate:** Records Rung 1–3 recovery-time drills (`replay-d1`, `host-failover`, `scheduled-chaos`) via `RecordDrillResult`, alarms on any lost event or RTO budget regression, and clears only on a clean pass or `AcknowledgeDrillAlarm`.
- **Replaceable projections & queries:** `StandardsIndex` and `ChaosDrillIndex` project `stream:seq` rows into `StandardsStore` (memory store included for tests and stories); `FleetDrift` and `ChaosHealth` require an authenticated `Operator`.

## Verification

```bash
pnpm --filter @rat-stack/standards typecheck
pnpm --filter @rat-stack/standards test
pnpm --filter @rat-stack/standards build
```

## Remove the cartridge

Remove `@rat-stack/standards` from the host Worker stack and delete `packages/standards`. Only `apps/steward` imports it, so remove that Worker or its standards routes first.
