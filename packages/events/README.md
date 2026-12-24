# Events cartridge

`@rat-stack/events` records one `request` event for each HTTP request. It owns request capture and its privacy rules: visitor ids, the visitor salt, the `daily` and `persistent` identity modes, the list of query keys it keeps, path masking, and geography limits.

The rest of the repo sees only ports in `@rat-stack/core`:

- `EventSink` in `@rat-stack/core/event-sink` takes `RawEvent` values. Its default drops them, so a composition without a sink still serves.
- `@rat-stack/core/events-off` exports the same `events` and `memoryEvents` names with capture off.
- `RawEventSchema` and `IdentityModeSchema` are the wire contract.

`apps/site/src/events.ts` is the only file outside this package that imports it. The `rat-stack-boundaries/no-cross-layer-imports` rule enforces that.

```ts
export { events, memoryEvents } from "@rat-stack/events/site";
```

- `events({ enabled, id })` declares the Basin resources. When `enabled` is true, it also returns the capture function. When `enabled` is false, it returns `undefined` and the Worker serves with capture off.
- `memoryEvents(salt)` returns the same capture function over an in-memory sink, plus `recorded`, for privacy tests.

## Remove the cartridge

1. Replace the line in `apps/site/src/events.ts` with:

   ```ts
   export { events, memoryEvents } from "@rat-stack/core/events-off";
   ```

2. Remove `@rat-stack/events` from `apps/site/package.json` and delete `packages/events`. Keep the site tests and the CLI unchanged.
3. Delete every key beginning with `packages/events/` from `tools/oxlint/landmines/baseline.json`. The budget check rejects entries for deleted files.
4. In `.brain/data/retention-policy.json`, move the `${id}VisitorSalt` row from `resources` to a retained-state record with the operator and disposition for each stage. Keep the Basin package and its bucket and stream policies. Intake also uses Basin.
5. In `SPEC.md`, retire the L3 request geography citation and the L6 Events procedure. Keep the evidence labels and the remaining citations. Record the fallback in `README.md`, `AGENTS.md` and `.brain/areas/analytics.mdfx`. Keep the system page and historical code references.
6. Run `pnpm install` to refresh `pnpm-lock.yaml`, then `pnpm git-snapshot`, `pnpm check:landmines` and `pnpm turbo run check test build --summarize`. Review the infrastructure plan separately before applying changes.

The disposable application check in `apps/site/test/cartridge-removal.test.ts` runs the fallback above with the package absent. It typechecks both apps including fixtures, runs Worker and privacy tests and checks that a planted CLI import fails. The full gate checks the repository records after removal.

### State disposition

- **Disabled:** `EVENTS_ENABLED` is false while `@rat-stack/events` stays installed. The Worker serves with capture off and emits no visitor cookie, while the Stack keeps declaring the R2 bucket, Basin stream, and visitor salt so existing state survives.
- **Removed:** `@rat-stack/events` leaves the repository and `apps/site/src/events.ts` points at `@rat-stack/core/events-off`. Capture, visitor cookies, and Basin declarations leave the running application, while the retained R2 bucket, Basin stream, and visitor salt stay in the cloud account under their production retention policy until explicitly destroyed.
- **Destroyed:** An operator explicitly deletes the retained R2 bucket, Basin stream, and visitor salt in the cloud account and verifies deletion. Removing the cartridge never authorizes destruction on its own.

## Check

Run `pnpm --filter @rat-stack/events test`. The tests are property and model based. `apps/site/test/worker-events.test.ts` proves the Worker wires any capture function with live settings and runs its background work through `waitUntil`.
