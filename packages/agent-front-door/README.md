# Agent front door

This cartridge mounts a site's capability lists at `/api/*`, `/openapi.json` and `/mcp`. It handles A2A message envelopes, discovery documents, agent skills and the Web Bot Auth public-key directory. The application supplies the origin, server information, cards, guide, skill data, search and read answers, private tracing and capability services.

## Wire the cartridge

Add `"@rat-stack/agent-front-door": "workspace:*"` to the site's dependencies. Use `apps/site/src/agent-front-door.ts` as the composition point. It selects the public or authenticated contracts and loads the MCP transport on demand. Mount `agentRoutes` inside the application's service layers and `protectAgents` inside its HTTP security and privacy middleware. Keep the reader's HTML and Markdown negotiation in the application.

For legacy clients, yield `bindLegacyMcp` in the Worker and pass the router to the protection middleware. Omitting the router keeps the modern stateless transport. The object uses each external session ID as its name. Its `session` entry stores the initialize body and three replay headers. The current internal ID lives in memory. Both workers use the protocol helpers from `@rat-stack/capability/legacy-mcp`. Workshop owns its separate `WorkshopLegacyMcp` namespace.

Declare the three native limits in Worker setup. Production uses `API_PER_IP` (1001, 120/minute), `EXECUTE_GLOBAL` (1002, 300/minute) and `EXECUTE_PER_IP` (1003, 6/minute). The site allocates the per-stage block and keeps `INTEREST_PER_IP` (1004) and `SWAG_SUBMIT_GLOBAL` (1005). Sandbox execution and `CODE_SANDBOX` stay with the code mode cartridge.

The main Stack passes its existing zone to `dnsAid` outside local development. Omit that call to skip DNS-AID. Preview only declares Website and RpcBackend.

## Remove the cartridge

Replace the contents of `apps/site/src/agent-front-door.ts` with this export.

```ts
export * from "./agent-front-door-off.js";
```

1. Remove the dependency from `apps/site/package.json` and delete `packages/agent-front-door`. Remove the four DNS-AID rows from `.brain/data/retention-policy.json` and run `pnpm install`. The same seam disables the Stack declarations, native bindings, discovery cache entries, Link advertisements and hosted transports. Keep the Workshop, interest, swag, code mode and reader wiring.
2. Remove the hosted suites `api-refusal`, `code-mode-caps`, `join-interest`, `legacy-mcp-routing`, `legacy-mcp-session` and `mcp-privacy` under `apps/site/test`. Retire the hosted route, guide and binding assertions in the mixed site and infra suites. Rebuild the site and Website to drop the generated guide pointers and discovery metadata. Keep the off fixture, reader, privacy, Workshop and independent intake tests. Update the site's editorial links, system page and smoke checks for the interfaces your project publishes. Run `pnpm git-snapshot` after editing tracked source pages.
3. Run `pnpm turbo run check test build --summarize`. The disposable workspace tests in `packages/core/test/cartridge-removal.test.ts` and `apps/site/test/cartridge-removal.test.ts` check the replacement and reject a retained import.

Removing declarations does not retire live records. The four shared records `DnsAidIndexSvcb`, `DnsAidA2aSvcb`, `DnsAidMcpSvcb` and `DnsAidIndexTxt` retain on removal. Arrange an approved DNS cutover to stop advertising the service. Removing the Durable Object binding can schedule namespace deletion and end sessions. Review the plan, verify recoverable state or agree on session expiry, and obtain owner approval before applying any replacement or deletion.
