# Flags cartridge

The site reads flags through `@rat-stack/core/flags`. The only site module that imports `@rat-stack/flags` is `apps/site/src/flags.ts`. It supplies Config and Cloudflare KV readers and re-exports the adapters used by the local Worker tests. The site has no operator ledger binding. A composition that installs the operator adapter writes to a Durable Object ledger and projects values to KV.

## Remove the cartridge

Replace the entire contents of `apps/site/src/flags.ts` with this fallback.

```ts
import { Flags, eventFlags } from "@rat-stack/core/flags";

export const flagsLayer = Flags.defaults(eventFlags);
export const liveFlagsLayer = flagsLayer;
```

Both readers now return the declared defaults. `EVENTS_ENABLED` is false and `EVENTS_IDENTITY_MODE` is daily, even where Config or KV previously overrode them. Core supplies an in-memory audit journal and an unavailable ledger. Calling `flip_feature_flag` or `record_flag_evidence` against that ledger fails with `FlagStorageError`.

1. Retire the provider tests in `apps/site/test/flag-{control,ledger,read}-runtime.test.ts` and their entries in `apps/site/vitest.runtime-suite.ts`. Remove `flag-ledger-worker.ts` and `flag-ledger-protocol.ts` from `apps/site/test/fixtures`. Keep `eventually`, `localServices` and their imports in `flag-ledger-client.ts` for the other runtime suites. Remove the rest of that fixture. Reconcile the retired test budgets with `pnpm check:landmines`.
2. Keep the capture and background work checks in `apps/site/test/worker-events.test.ts`. Change the expected identity mode to `daily` because the fallback ignores the supplied `persistent` override.
3. Remove the `@rat-stack/flags` dependency from `apps/site/package.json` and delete `packages/flags`.
4. Update the retention inventory and documentation that reference the retired adapter, then run `pnpm install`, `pnpm git-snapshot` and `pnpm turbo run check test build --summarize`. Review the infrastructure plan separately before applying any change.

### State disposition

- **Disabled** means a flag is off while the adapters stay installed. The ledger and KV still belong to the deployment that provisioned them.
- **Removed** means the application uses the fallback. The production KV namespace has a retention policy. Its operator owns the retained data. If a deployment also bound a ledger, stop writers, reconcile pending attempts, drain projection markers and alarms, and record who will retain or migrate its receipts and state before detaching it. Check the plan for every stage.
- **Destroyed** means an authorized operator deleted the named resources and verified their absence. Removing the adapter never authorizes deletion.
