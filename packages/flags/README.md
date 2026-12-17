# Flags cartridge

The site reads flags through `@rat-stack/core/flags`. The only site module that imports `@rat-stack/flags` is `apps/site/src/flags.ts`. It supplies Config and Cloudflare KV readers for the Worker. The ledger Worker, client and runtime suites live in `packages/flags/test`. The site has no operator ledger binding. A composition that installs the operator adapter writes to a Durable Object ledger and projects values to KV.

## Remove the cartridge

1. Replace the entire contents of `apps/site/src/flags.ts` with this fallback.

```ts
import { Flags, eventFlags } from "@rat-stack/core/flags";

export const flagsLayer = Flags.defaults(eventFlags);

export const liveFlagsLayer = flagsLayer;
```

Both readers now return the declared defaults. `EVENTS_ENABLED` is false and `EVENTS_IDENTITY_MODE` is daily, even where Config or KV previously overrode them. Core supplies an in-memory audit journal and an unavailable ledger. Calling `flip_feature_flag` or `record_flag_evidence` against that ledger fails with `FlagStorageError`.

2. Remove `@rat-stack/flags` from `apps/site/package.json` and delete `packages/flags`. Keep the site tests and the CLI unchanged.
3. Delete every key beginning with `packages/flags/` from `tools/oxlint/landmines/baseline.json`. The budget check rejects entries for deleted files.
4. In `.brain/data/retention-policy.json`, move the `FeatureFlags/Store` row from `resources` to a retained-state record with the operator and disposition for each stage. Keep the historical lint result and `.brain/data/flags-ladder-proof.json` as dated evidence.
5. In `SPEC.md`, retire the L6 Flags procedure. Keep the evidence labels and the remaining citations. Record the fallback in `README.md`, `AGENTS.md` and `.brain/areas/flags.mdfx`. Keep the system page and historical code references.
6. Run `pnpm install` to refresh `pnpm-lock.yaml`, then `pnpm git-snapshot`, `pnpm check:landmines` and `pnpm turbo run check test build --summarize`. Review the infrastructure plan separately before applying changes.

The disposable application check in `apps/site/test/cartridge-removal.test.ts` runs the fallback above with the package absent. It typechecks both apps including fixtures, runs Worker and privacy tests and checks that a planted CLI import fails. The full gate checks the repository records after removal.

### State disposition

- **Disabled** means a flag is off while the adapters stay installed. The ledger and KV still belong to the deployment that provisioned them.
- **Removed** means the application uses the fallback. The production KV namespace has a retention policy. Its operator owns the retained data. If a deployment also bound a ledger, stop writers, reconcile pending attempts, drain projection markers and alarms, and record who will retain or migrate its receipts and state before detaching it. Check the plan for every stage.
- **Destroyed** means an authorized operator deleted the named resources and verified their absence. Removing the adapter never authorizes deletion.
