# Database

The [feedback foundation](../../apps/site/src/auth/foundation.ts) chooses one `DatabaseVendor`. To switch vendors, change only the module specifier on its `databaseVendor` import between `@rat-stack/database/vendor/d1` (the default) and `@rat-stack/database/vendor/hyperdrive-postgres`. The private Worker supplies that resource to `databaseAuthLayer`. Better Auth loads the matching Cloudflare adapter and manages its own tables. The public Worker forwards enabled requests to the private Worker.

For Hyperdrive, configure `DATABASE_POSTGRES_HOST`, `DATABASE_POSTGRES_DATABASE`, `DATABASE_POSTGRES_USER`, and the secret `DATABASE_POSTGRES_PASSWORD` at deploy time. `DATABASE_POSTGRES_PORT` defaults to 5432. Supply an existing Postgres database reachable by Hyperdrive and the migration runner. The runner connects directly to the origin over TLS. The private Worker uses the Hyperdrive binding with query caching disabled.

Both foundations declare the RunLog schema. Callers that also need the `RunLog` service use the full `D1` or `HyperdrivePostgres` layer. The feedback Worker does not record runs.

## State disposition

- **Swapped** means the next deployment points to the other vendor. Schema migrations create tables and do not transfer rows. Before cutover, stop writers, back up the source and agree on a rollback plan. Retain the D1 database or the Hyperdrive configuration and Postgres schema until the owner verifies the transfer or approves a fresh start. Preserve user IDs and account links, feedback and device records, and RunLog IDs, person IDs, outcomes and timestamps. Explicitly migrate or revoke sessions and verification credentials. Check row counts, sign-in, session validity and recent runs on the target before resuming writes.
- **Disabled** means `AUTH_ENABLED=false` leaves the database foundation and signing secret in place. The private feedback service stops accepting requests. Existing Better Auth users, sessions and RunLog rows remain. Disable any independent RunLog writers separately.
- **Removed** means replace or remove database-backed Auth and RunLog consumers before removing the cartridge. Review each stage's plan, stop writers and assign an owner to retain or migrate the D1 database, Hyperdrive configuration, Postgres schema, Better Auth tables and RunLog records. Detaching a binding leaves the origin data in place.
- **Destroyed** means an authorized operator separately approved deletion of named resources and verified their absence. Check D1, Hyperdrive and the origin schema independently. Deleting Hyperdrive does not drop Postgres tables. Verify the disposition of Better Auth users and sessions, RunLog records, backups and the signing secret against the approved retention policy.

Swapping, disabling or removing code never grants permission to delete live data.

## Local checks

Run `pnpm --filter @rat-stack/core test test/cartridge-removal.test.ts` for the isolated site swaps and missing-dependency controls. Run `pnpm --filter @rat-stack/auth test` for the Worker binding and migration plans and `pnpm --filter @rat-stack/database test` for RunLog on SQLite and PGlite. These checks do not deploy resources or verify a live migration.
