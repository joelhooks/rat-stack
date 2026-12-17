# Capability sandbox

`layerSubprocess` uses a restricted Node `vm` context as defense in depth for agent-written code, not as a security boundary for hostile code; authorized capabilities can still reach the network, so untrusted code belongs in the Worker-loader sandbox.

# HTTP routes, provide hooks, and failures

`toHttpApi` serves a contract with an `http` route at that method and path. Each `:name` path segment reads the input field of that name, and a segment that names no input field is a type error in `defineContract` (and a throw in `toHttpApi` for contracts only known as `AnyContract`). Without `http`, a contract answers `POST /<name>` with a JSON body.

There is no raw middleware option. A host reaches into a request only through two hooks:

- **`provide`:** a list of `{ tag, failure, from }`. `from(request)` either succeeds with the service for `tag`, which the route's handler then reads, or fails with a value of `failure`, a declared schema that is encoded like any other failure (its `httpApiStatus` annotation is the status, and `HttpApiSchema.encodeToWithHeaders` can add headers such as `WWW-Authenticate`). A hook cannot answer a response. When it succeeds, decode, handler and encode always run. It is the HTTP twin of `CurrentPersonMiddleware` in `packages/auth`. The projection's layer requires whatever the hooks' `from` functions require, and no longer requires the services the hooks provide.
- **`decodeRefusal`:** renders a request the route could not decode (query, params, payload or headers) as the host's own body, through Effect's `HttpApiMiddleware.layerSchemaErrorTransform`. Without it, a decode refusal is Effect's empty 400. It never sees response encoding errors.

A handler's failure leaves only through the contract's failure schema. A union failure answers each member's own `httpApiStatus` (422 when a member has none), and encoding drops fields the member does not declare. A failure the schema does not declare is a 500 with an empty body.

# Authorization

A contract opts in with `authorization: { action, policyClass, surfaces? }`. The host supplies `Authorize`. Its adapter resolves the principal, credential, resource grant and current revision from trusted state. Only the decoded capability input comes from the caller. The server supplies the surface. A direct call defaults to `session`, and the sandbox dispatcher supplies `code-mode`. An omitted surface list allows every projection to ask the adapter. An empty list denies all calls.

A refusal stops the call before approval or handler entry. Projections receive a fixed public reason and the verdict. HTTP uses 401 for `unauthenticated`, 403 for `forbidden` and 503 for `unknown-fail-closed`. In a Code Mode list with protected tools, each invoked tool requests its own approval after authorization. Lists with no authorization declarations keep their existing program approval.

## Portable policy checks

[The versioned cases](vectors/authority-boundary.v1.json) are a JSON array. For each entry, pass `input` to the policy decision point and compare its verdict with `expected`. Report mismatches by `id`. An Effect adapter can use `yield* verifyAuthorityPdp(pdp, vectors)` from `@rat-stack/capability/authority`. The verifier accepts a pure function or an Effect, checks the input file, and returns `total`, `passed` and `mismatches`. Adapter failures stay in the Effect error channel.

- `stateStatus` covers the principal, revocation and grant lookups together. Only a complete, current snapshot is `known`. Compare both the grant revision and revocation epoch with their current values.
- `resourceGrant` lists actions granted to this principal on this resource. An empty list records a known absence of permission. `peerGrant: "active"` means a current grant from the sender to the target inbox. A known revoked or expired grant denies delivery. Unavailable evidence yields `deny:unknown-fail-closed`.
- OAuth uses `board` for channels, `space` for workspaces and organization policy, and `inbox` for inboxes. Scope names include `board:write`, `space:claim`, `inbox:read` and `inbox:deliver`. A domain wildcard covers invocation only. Policy changes require the exact administrative scope, owner authority and an explicit resource grant.
- The reference policy limits federated credentials to external collaborators. It treats channel creation as an owner operation. A session can elevate a collaborator's claim permission explicitly. Local and federated collaborator credentials cannot claim.

## Code mode grants and admission

Build a projection for one authenticated caller. Supply a nonblank opaque key in `host.caller`. Omit the host only for an intentionally shared anonymous bucket. Use `visible` to omit a tool from discovery and execution. The broker calls `authorize` with decoded input inside the watched handler boundary. A revoked grant returns `deny`. Existing contract policy and approval still apply.

Provide `CodeModeAdmission` from a scoped `openAdmissionWindow()` to enforce local limits. The default port has no limits. Use a shared admission port for deployment-wide limits. Never reuse a request's runtime, layer, grant or pending promise in another Worker request. The local window retains only completed data. Each update uses its own scoped actor.

Retry only when `retry.safe` is true. Respect `retryAfterMs` for a rate limit. Unknown host loss never permits automatic retry. A timeout may be retried only if no write handler started.

The grant and admission additions come from Clan Tails, written from the 2026-12-16 behavioral specification without consulting the reference implementation. The section 6 name review covered the projection, execution evidence, tests and patch additions. The trace uses `run.outputBytes`. No external runtime or storage is required.
