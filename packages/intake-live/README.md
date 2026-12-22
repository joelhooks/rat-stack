# Live intake

`liveIntakeAdapter` implements core's `IntakeAdapter` port for the site. It signs page tickets, seals intake statements under a key held for each contact, opens them for the operator reader and scores applications for abuse. The abuse scorer routes through `@rat-stack/judge-router`, so this package is the only one that pulls the router into the site.

The package binds no resources. The host passes two storage stubs, `tickets` and `vault`. In rat-stack, `@rat-stack/interest` passes its own Durable Object for both.

## Wire the adapter

`apps/site/src/intake-live.ts` is the only file outside this package that imports it. It exports `intakeAdapter` as an `Option`. The signup seam in `apps/site/src/interest.ts` passes that value to `declareInterest`. The site's fallback tickets in `apps/site/src/site-tickets.ts` read the same value. `rat-stack-boundaries/no-cross-layer-imports` rejects any other import.

`TYPESAFE_API_KEY` is optional. Without it, the scorer uses code signals only and calls no model.

## Remove the cartridge

Replace the contents of `apps/site/src/intake-live.ts` with this export.

```ts
export { intakeAdapter } from "@rat-stack/core/intake-off";
```

The site keeps serving pages. Links in confirmation emails still work. Ticket instructions become an unavailable message and `joinInterest` returns the closed response from core. Suggestions and swag refuse requests, because both need a signed ticket. The operator application, erasure, redelivery and backfill routes return 503. The Worker registers no intake sweep.

1. Remove `@rat-stack/intake-live` from `apps/site/package.json`, delete `packages/intake-live` and retire the site suites that need live tickets: `test/interest-live/intake-applications.test.ts`, `test/site-ticket-runtime.test.ts` and its fixture `test/fixtures/site-ticket-worker.ts`.
2. Remove the `packages/intake-live/` entries from `tools/oxlint/landmines/baseline.json`.
3. If no other host uses `@rat-stack/judge-router`, follow its README to remove it next.
4. Run `pnpm install`, `pnpm git-snapshot`, `pnpm check:landmines` and `pnpm turbo run check test build --summarize`.

**Settle stored applications before you deploy the removal.** The sealed statements and their keys stay in the `Interest` Durable Objects, and the site can no longer open, deliver or erase them. Drain pending deliveries and complete erasure requests first. Agree a retention date or an approved deletion with the owner. Restoring the seam makes the retained rows readable again.

## Check

Run `pnpm --filter @rat-stack/intake-live test` for tickets, sealing, mirroring and scoring. `apps/site/test/cartridge-removal.test.ts` compiles and runs the site and CLI with the fallback above and no package link, then checks that a planted import fails to resolve.
