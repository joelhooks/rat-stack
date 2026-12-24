# Shared Basin infrastructure

`@rat-stack/basin` declares the storage pipeline shared by events and intake. It has no event schemas, capture middleware, or intake behavior.

- `basinStream(name)` declares a retained R2 bucket and a private Pipelines stream.
- `icebergSink(options)` declares a retained Data Catalog, Iceberg sink, and `SELECT *` pipeline.
- `CatalogMaintenance` types the caller's compaction and snapshot-expiration settings.
- `IcebergSinkOptions` types the sink's names, table, maintenance settings, and catalog token variable.

The caller supplies each resource prefix. The declarations keep these logical IDs:

```text
${name}Bucket
${name}Stream
${name}Catalog
${name}Sink
${name}Pipeline
```

`icebergSink` reads `EVENTS_SINK_TOKEN` from the deploy environment. The sink always uses it, and it can reach every bucket in the account. We tried a token limited to one bucket, and Cloudflare refused to make the sink.

Cloudflare also keeps a token on the catalog, to run compaction and snapshot expiry. `catalogTokenVariable` names the variable that holds it. Use a token that can read and write only that bucket and its catalog. If the option is left out, or the variable is unset or empty, the catalog gets the sink's token. Each bucket needs its own token, so each caller names its own variable: events uses `EVENTS_CATALOG_TOKEN`, and `IntakeBasin` takes `catalogTokenVariable`. Nothing is borrowed from another table.

Moving the helpers did not change resource IDs, retention, or SQL. Events still owns its visitor salt and `events_raw` table selection. Intake still owns its table selection and maintenance policy.

## Check

Run `pnpm --filter @rat-stack/basin test`. The declaration property checks private ingest, retained resources, and isolated caller names, tables, and maintenance settings. A second property checks which token each catalog and sink gets. It declares an in-memory Alchemy Stack without applying resources.

Other packages import these helpers from `@rat-stack/basin`, never from `@rat-stack/events/basin`. The cross-layer import rule enforces this boundary.

Events no longer blocks its own removal through Basin. `packages/events/README.md` shows how to remove the cartridge.
