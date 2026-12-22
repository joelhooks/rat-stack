# Interest

Mischief passes an optional core `IntakeAdapter` to `declareInterest` to bind the existing `Interest` and `InterestIndex` Durable Objects. The cartridge supplies the intake and delivery Layers, the agent request gate, page tickets, confirmation and authenticated operator routes. The site supplies the page renderer and its shared rate limiter. Core owns the contracts.

`Interest` stores the record for each address, ticket or submission. Submission objects keep their `join:` prefix. The `index` instance of `InterestIndex` keeps the application and pending-work indexes. With `INTEREST_TOKEN_SECRET` configured, the Worker registers `*/5 * * * *` for reconciliation. Without the secret, or without an adapter, the two namespaces stay bound and no sweep runs.

## Remove the cartridge

Replace the contents of `apps/site/src/interest.ts` with this export.

```ts
export * from "./interest-off.js";
```

The site keeps serving public pages and the existing Drovr unsubscribe link. Ticket instructions become an unavailable message. The shared HTTP and MCP `joinInterest` contract returns the closed response from core. Confirmation returns 503, operator routes disappear and the Worker registers no sweep. Retired submission paths still return 410. Keep `INTEREST_PER_IP` in Mischief for suggestions, agent feedback and swag. Production uses namespace 1004.

Keep `apps/site/src/intake-live.ts`, its `@rat-stack/intake-live` dependency and `INTEREST_TOKEN_SECRET` in the site. Suggestions and swag still need signed, single-submission tickets. Only the disabled adapter declares the separate `SiteTicket` namespace. Each binding expires by alarm. A separate signing key derived from the existing secret invalidates outstanding tickets on the switch. Fetch a fresh ticket before resubmitting.

1. Remove `@rat-stack/interest` from `apps/site/package.json`, remove its live integration suite in `apps/site/test/interest-live`, and delete `packages/interest`. Keep the unsubscribe, shared limiter and disabled route tests.
2. Remove the entries for `packages/interest/` and `apps/site/test/interest-live/` from `tools/oxlint/landmines/baseline.json`.
3. Retire local links to `packages/interest/` in `SPEC.md` and the corresponding runtime claims. Keep the core protocol evidence. Update `README.md`, `AGENTS.md` and `.brain/areas/interest.mdfx` to describe the disabled service.
4. Run `pnpm install`, `pnpm git-snapshot`, `pnpm check:landmines` and `pnpm turbo run check test build --summarize`.

The disposable workspace in `apps/site/test/cartridge-removal.test.ts` compiles the site and CLI, exercises disabled signup, unsubscribe and the shared rate limit, and checks that a planted cartridge import fails to resolve. The local Worker test in `apps/site/test/site-ticket-runtime.test.ts` checks single-use tickets for suggestions and swag.

**Do not deploy the removal to an existing stack without a separate retention decision.** Removing the declarations can plan class deletion and permanent data loss. Preserve both namespaces, the token secret, alarms, erasure markers and outstanding delivery work. Before retirement, reconcile pending items, account for previously issued confirmation links, and verify retention or approved deletion with the owner. Inspect the provider plan for deletions, replacements and migrations. Reverting the seam cannot recover deleted state.
