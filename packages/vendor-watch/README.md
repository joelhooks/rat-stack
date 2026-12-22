# `@rat-stack/vendor-watch`

Pure `@alchemy.run/domain` + `effect` model for snapshotting external vendor API, MCP, documentation, and `llms.txt` surfaces and emitting structured diffs only when surfaces actually change. Zero runtime or vendor lock-in.

## Model

- **`VendorSurface` aggregate:** Accepts normalized surface snapshots (`RecordSnapshot`) keyed by `<vendor>:<kind>` (`openapi`, `mcp`, `docs`, `llms`). Identical `contentSha256` polls emit zero events; changes emit `SurfaceChanged` with a deterministic `added` / `removed` / `modified` diff. Operators triage changes with `DecideChange` (`keep`, `snooze`, or `route-to-desk`).
- **Replaceable projection & query:** `VendorWatchIndex` projects committed events into `VendorWatchStore` (memory store included for stories and Rung 1 wipe-and-replay tests); `VendorChanges` pages observed diffs for authenticated operators.

## Verification

```bash
pnpm --filter @rat-stack/vendor-watch typecheck
pnpm --filter @rat-stack/vendor-watch test
pnpm --filter @rat-stack/vendor-watch build
```

## Remove the cartridge

Remove `@rat-stack/vendor-watch` from the host Worker stack and delete `packages/vendor-watch`. Only `apps/steward` imports it, so remove that Worker or its vendor-watch routes first.
