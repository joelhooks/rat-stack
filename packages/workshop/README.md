# Workshop

Workshop serves the published Tokenmaxx directory and setup help. The site builds the content. Workshop reads only `/_content/workshop.json` and `/_content/tokenmaxx-help.json`, checks their generation and caches successful reads. Editorial pages, signup, interest and inbound mail stay with the site and Stack.

## Wire the cartridge

1. Add `"@rat-stack/workshop": "workspace:*"` to the site's dependencies.
2. In `apps/site/src/workshop.ts`, call `defineWorkshop` from `@rat-stack/workshop/cloudflare` with the entry URL, private observability, generated content version, scoped asset upload, asset reader Layer and the shared routing and session helpers from `@rat-stack/capability/legacy-mcp`. The root export provides `workshopAssets`, the reader service and the HTTP, RPC and MCP composition.
3. Export the resulting `Workshop` as default and `yield* Workshop` in `apps/infra/alchemy.run.ts`. The same entry is measured by `pnpm --filter @rat-stack/site startup:check`. Keep it outside Mischief.

Cloudflare routes on ratstack.sh cover `/tokenmaxx/mcp*`, `/tokenmaxx/rpc*`, `/tokenmaxx/api/*` and `/tokenmaxx/openapi.json`. MCP and RPC expose the directory and attendee help. Only the HTTP API includes operator actions. The existing help settings read `TOKENMAXX_ATTENDEE_HASHES`, `TOKENMAXX_TEST_HASHES`, `TOKENMAXX_WORKSHOP_CODE` and `TOKENMAXX_HELP_OPERATOR_TOKEN`. Keep their values private.

The `Workshop` Worker binds `WorkshopLegacyMcp` by session ID with storage key `session` and `WorkshopHelpDesk` by instance name `desk`. The latter owns the SQLite reports, answers and expiry alarm. Preserve these identifiers across upgrades.

## Remove the cartridge

Replace `apps/site/src/workshop.ts` with the following default export. The Stack can keep yielding it. While installed, the equivalent default export is available from `@rat-stack/workshop/off`.

```ts
import { Effect } from "effect";

export default Effect.void;
```

1. Remove the Workshop measurement from the worker list in `apps/site/scripts/startup-report.ts`. Keep the Mischief isolation check.
2. Remove `apps/site/test/workshop-*.test.ts` and the fixtures `help-desk-protocol.ts`, `help-desk-worker.ts`, `workshop-help.ts` and `workshop-help-worker.ts`. Keep `tokenmaxx-workshop.test.ts` and the content generator.
3. Delete the site's dependency and `packages/workshop`. Run `pnpm install`, then `pnpm turbo run check test build --summarize`. The public pages and mail forwarding remain wired independently.

Removing a Worker declaration can schedule deletion of both Durable Object namespaces. The fallback supplies no automatic retention. Before applying any plan, verify retention or export and verify recoverable state for both namespaces. Keep the existing deployment until the owner approves any replacement or deletion.
