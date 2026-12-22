# Wiki cartridge

`@rat-stack/wiki` checks a whole batch of wiki pages, then publishes it as one revision or refuses it. It is an in-memory Alchemy Domain model. Rat-stack does not mount or deploy it, and the static content build does not use it.

- `Wiki` owns one site's head and revision history. `ValidateBatch` checks a change without recording it. `CommitBatch` needs the revision the operator expects. `RollbackToRevision` checks an old state and records it as a new revision.
- `WikiHistory` lists revisions. `WikiIndex` projects accepted revisions for the `WikiPage`, `WikiBacklinks` and `WikiGraph` queries.
- `WikiOperatorApi` carries the commands and history. `WikiPublicApi` only reads.

Each candidate goes through the compiler from `@rat-stack/lore/wiki-compiler`, the same one the static build uses.

## Mount it

Import by source path, for example `@rat-stack/wiki/Wiki/Wiki.model`. The host supplies:

- `operatorTokenLayer(token, sites)` from `@rat-stack/wiki/Wiki/Operator.middleware`. A missing or empty token refuses every operator call. `sites` sets the public boundary for each site.
- `WikiIndexStore` from `@rat-stack/wiki/Wiki/Index/WikiIndexStore`. `wikiIndexMemory` in `Wiki/Index/WikiMemory` is the in-memory version.

The [wiki system page](https://ratstack.sh/systems/wiki) records the size limits to settle before choosing durable storage.

## Check

Run `pnpm --filter @rat-stack/wiki check` and `pnpm --filter @rat-stack/wiki test`. `pnpm --filter @rat-stack/wiki test:capacity` measures memory use and needs a built `@rat-stack/lore`.

## Remove the cartridge

1. Disconnect `WikiOperatorApi`, `WikiPublicApi` and the index store from the host, then remove its dependency. No rat-stack app has one.
2. Delete `packages/wiki` and `.brain/areas/wiki.mdfx`, and drop the `packages/wiki` override from `oxlint.config.ts`.
3. Run `pnpm install` and `pnpm turbo run check test build --summarize`.

Rat-stack stores no wiki data, so there is nothing to destroy. A host that added storage must decide what happens to its revision events first.
