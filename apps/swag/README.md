# Swag server

`@rat-stack/swag-server` hosts the Swag Domain APIs, connects Mischief to the private intake service and writes sealed contact and evidence envelopes to D1. The Shelf event log owns stock, reservations, shipment decisions and withdrawal records. The vault holds ciphertext, erasure markers and the published wall. An operator holds the private drop key outside both Workers.

The site imports this integration only in `apps/site/src/swag.ts`. The main Stack calls `swagStack(mischief)` through that file. Mischief supplies the copy, page lookup and shared IP limit. The server declares `SWAG_SUBMIT_GLOBAL` (production namespace 1005, 20 per minute). The site keeps `INTEREST_PER_IP` (1004) for signup, suggestions and feedback.

Mischief receives the `SWAG` service, the `SwagVaultDatabase` D1 binding and four redacted settings (`SWAG_INTAKE_TOKEN`, `SWAG_PEPPER`, `SWAG_ID_KEY`, `SWAG_SEAL_PUBLIC_KEY`). Only SwagWorker receives `SWAG_OPERATOR_TOKEN`. Missing intake configuration leaves the public pages offline and refuses tool calls before minting or spending a ticket.

## Remove the cartridge

First settle pending shipments, withdrawals, publication changes and contact erasure. Preserve a working operator path for any remaining obligations. Check the production Alchemy plan with the owner before applying any change. Production retains `SwagWorker`, `SwagVaultDatabase`, `Swag.DomainBackfill` and `Swag.DomainBackfillRun`. Retention leaves physical resources behind when Alchemy drops their state records. The Worker can still run and expose its authenticated endpoints. Record its identity, Shelf Durable Object namespaces, D1 ID, migrations and key custody. Losing the Shelf history can double-allocate stock. Losing the vault or private keys can make an approved shipment impossible. Keep deletion markers through recovery. Destruction and key retirement require a separate decision.

1. Replace `apps/site/src/swag.ts` with this export.

```ts
export * from "./swag-off.js";
```

2. Remove `@rat-stack/swag-server` from `apps/site/package.json`, delete `apps/swag` and remove the live integration tests `apps/site/test/swag.test.ts` and `apps/site/test/swag-limits.test.ts`. Remove the two stale timeout entries for `apps/swag/vitest.config.ts` from `tools/oxlint/landmines/baseline.json`. Keep the shared limiter assertion.
3. Keep `packages/swag` for the Domain model, Lean proofs, migrations and operator tooling. Keep the core contracts, privacy rules, offline adapter and site copy. Run `pnpm install` and `VITEST_MAX_WORKERS=4 pnpm turbo run check test build --summarize`.

The offline adapter omits the service, vault, submission limiter and Stack URL. The pages still explain availability. HTTP and MCP return `SwagOffline`. The disposable workspace tests check the fallback and plant a forbidden import to prove the package is gone.
