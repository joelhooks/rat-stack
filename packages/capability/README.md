# Capability sandbox

`layerSubprocess` uses a restricted Node `vm` context as defense in depth for agent-written code, not as a security boundary for hostile code; authorized capabilities can still reach the network, so untrusted code belongs in the Worker-loader sandbox.

# HTTP routes, provide hooks, and failures

`toHttpApi` serves a contract with an `http` route at that method and path. Each `:name` path segment reads the input field of that name, and a segment that names no input field is a type error in `defineContract` (and a throw in `toHttpApi` for contracts only known as `AnyContract`). Without `http`, a contract answers `POST /<name>` with a JSON body.

There is no raw middleware option. A host reaches into a request only through two hooks:

- **`provide`:** a list of `{ tag, failure, from }`. `from(request)` either succeeds with the service for `tag`, which the route's handler then reads, or fails with a value of `failure`, a declared schema that is encoded like any other failure (its `httpApiStatus` annotation is the status, and `HttpApiSchema.encodeToWithHeaders` can add headers such as `WWW-Authenticate`). A hook cannot answer a response. When it succeeds, decode, handler and encode always run. It is the HTTP twin of `CurrentPersonMiddleware` in `packages/auth`. The projection's layer requires whatever the hooks' `from` functions require, and no longer requires the services the hooks provide.
- **`decodeRefusal`:** renders a request the route could not decode (query, params, payload or headers) as the host's own body, through Effect's `HttpApiMiddleware.layerSchemaErrorTransform`. Without it, a decode refusal is Effect's empty 400. It never sees response encoding errors.

A handler's failure leaves only through the contract's failure schema. A union failure answers each member's own `httpApiStatus` (422 when a member has none), and encoding drops fields the member does not declare. A failure the schema does not declare is a 500 with an empty body.

## Early watchdog timeouts

Each synchronous evaluation has its own budget: one second, or the time the run has left if that is shorter. Node's `vm` watchdog can fire a few milliseconds before that budget is spent. Its timer starts from libuv's cached loop time, which on Linux comes from `CLOCK_MONOTONIC_COARSE` and loses its fraction of a millisecond. When a virtual machine's clock tick runs late, that time lags further.

The runner therefore accepts Node's timeout code up to `watchdogAllowance`, 10 ms, before the budget. Measured on 2027-01-01 by comparing the elapsed time with the budget on real infinite loops:

| Setup | Node | Budget | Timeouts | 1 ms or more early | Earliest | Worst clock lag |
| --- | --- | --- | --- | --- | --- | --- |
| Linux host, 4 busy processes on 4 CPUs | 24.22.1 | 20 ms | 16,908 | 0 | 0.814 ms | not read |
| Linux host, 24 busy processes on 4 CPUs | 24.22.1 | 20 ms | 60,966 | 0 | 0.892 ms | not read |
| One 8-CPU KVM guest on 8 CPUs | 24.24.0 | 100 ms | 4,158 | 0 | 0.793 ms | 3.988 ms |
| Two 8-CPU KVM guests sharing 8 CPUs | 24.24.0 | 100 ms | 20,358 | 527 | 4.738 ms | 7.265 ms |
| Two 8-CPU KVM guests sharing 8 CPUs | 24.24.0 | 1,000 ms | 2,100 | 35 | 3.283 ms | 7.571 ms |

Ten milliseconds covers the worst lag plus the dropped fraction.

A timeout code that arrives earlier than that stays `ExecutionFailure`, and its message gives the elapsed time and the budget. When a run has 10 ms or less left, the elapsed check always passes, so the code alone decides. An ordinary throw never reaches this check: the code wrapped around the program catches it inside the context and reports `threw`, whatever code it carries. A program can still get a forged code past that wrapper, for example with a throwing setter on `Error.prototype` that runs when a failed tool call is delivered. With more than 10 ms left the elapsed check refuses it. With 10 ms or less it is reported as a timeout. That is accepted, because any program can get a real timeout by looping, and a timeout after a write is never marked safe to retry. Scaling the allowance down for small budgets would misreport real watchdogs instead. `test/sandbox-watchdog.test.ts` covers each case.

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
