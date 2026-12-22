# `@rat-stack/steward-server`

Portable Worker cartridge that hosts `@rat-stack/standards` and `@rat-stack/vendor-watch` on either Cloudflare Workers or a self-hosted `celld` runtime without changing any Domain code.

## Architecture

- **Authoritative state:** `RepoStandard`, `ChaosDrill`, and `VendorSurface` Domain Durable Objects commit events atomically.
- **Replaceable read index:** `StewardIndexDatabase` (SQLite/D1 via `migrations/0001_steward.sql`) stores `stream:seq` rows with SQLite `BEFORE INSERT` triggers that abort divergent replays at the same position.
- **Fail-closed auth:** Both `/standards` and `/vendor-watch` require `Authorization: Bearer <STEWARD_OPERATOR_TOKEN>` checked in constant time (`Mac.timingSafeEqual`). Missing or empty configuration refuses every request. Only `GET /healthz` is unauthenticated and returns zero domain data.
- **Portable hosting:** Both domain packages import only `@alchemy.run/domain` and `effect`. Deploy the same `StewardWorker` on Cloudflare Workers via `stewardStack` or on a local `celld` host (`STEWARD_HOST=celld`).

## Chaos engineering & RTO rungs

1. **Rung 1 (CI on every PR):** Wipe the SQLite/D1 read index (`wipeStewardIndexStatements`), replay every authoritative event, assert 100% query parity and zero lost events, and record the measured RTO in `ChaosDrill` (`steward:replay-d1`).
2. **Rung 2 (Host failover & portability):** Cold-boot `StewardWorker` under local workerd or a fresh `celld`/Cloudflare host, run `runLiveStewardDrill` (`host-failover`), verify unauthenticated refusal, authenticated write/projection parity, and RTO within budget.
3. **Rung 3 (Scheduled recurring chaos):** `StewardWorker` registers a Cron Trigger (`0 */6 * * *`) that verifies index health on every tick and records `RecordDrillResult` into `ChaosDrill` (`steward:scheduled-chaos`), raising an alarm on any regression or lost event.

## Remove the cartridge

Remove `stewardStack` from your Alchemy Stack and delete `apps/steward`. No other workspace package depends on it. Production retains `StewardWorker` and `StewardIndexDatabase` when deployed in `prod`.
