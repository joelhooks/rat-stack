# The authority boundary model

A request reads a grant. The owner revokes it before the handler runs. Can the request still write?

[AuthorityBoundary.tla](AuthorityBoundary.tla) checks that race and a second one where a token refresh overlaps a role downgrade. It also checks refusal, policy changes, missing evidence and decisions across three surfaces. [AuthorityBoundaryApproval.tla](AuthorityBoundaryApproval.tla) checks whether authority still permits a write after a person approves it. These are bounded safety checks for [laws 1 through 3](../../../SPEC.md#3-conditional-conformance-laws-v01).

## Run it

```sh
pnpm turbo run build --filter=@rat-stack/spec --filter=@rat-stack/capability --summarize
pnpm --filter @rat-stack/core test test/authority-boundary-spec.test.ts
pnpm --filter @rat-stack/core exec tla-ts -config spec/AuthorityBoundary.cfg spec/AuthorityBoundary.tla
pnpm --filter @rat-stack/core exec tla-ts -config spec/AuthorityBoundaryApproval.cfg spec/AuthorityBoundaryApproval.tla
```

On 2026-12-16, `tla-ts` 0.0.10 generated 23,336 states for [the baseline](AuthorityBoundary.cfg). It found 12,968 distinct states and finished with zero queued. All seven invariants held. The [approval check](AuthorityBoundaryApproval.cfg) generated 44 states and found 32 distinct states with zero queued. All four invariants held.

The [suite](../test/authority-boundary-spec.test.ts) requires both searches to finish with at least 12,968 and 32 distinct states respectively. A smaller search can mean that a transition became unreachable. A `notChecked` result from the [Node checker](../../spec/README.md) fails the test.

## Approval wait

The companion model follows one member post. Its eight initial states combine an active or inactive grant, a member or collaborator role and a known or unknown lookup. Only a member with an active grant and a known lookup reaches `ApprovalPending`. During the wait, each of the three facts can change once, in any order. Approval moves the request to `ApprovalGranted`. The final decision either enters the handler or denies the request. Both outcomes are terminal. This check covers successful approval only.

`TypeOK` bounds the phases and authority facts. Each weaker configuration turns off `RecheckAfterApproval` and checks one rule. The counts below stop at the first violation.

| Invariant | Required at handler entry | Change while pending | Distinct states |
| --- | --- | --- | --- |
| [NoExecutionAfterRevocation](AuthorityBoundaryApprovalNoExecutionAfterRevocation.cfg) | Active grant | Grant revoked | 31 |
| [NoExecutionAfterDowngrade](AuthorityBoundaryApprovalNoExecutionAfterDowngrade.cfg) | Member role | Role reduced to collaborator | 33 |
| [UnknownFailsClosed](AuthorityBoundaryApprovalUnknownFailsClosed.cfg) | Known lookup | Lookup unavailable | 34 |

### Approval action map

The [replay](../test/authority-boundary-spec.test.ts) drives each five-state trace twice. `startApproval` forks the request. The replay fiber owns authority changes. Two [Deferred barriers](../../spec/src/replay.ts) inside `Approval.approve` let the driver observe each phase without a timer.

- `Init` starts each failing trace with a member, an active grant, a known lookup and zero writes.
- `AuthorizeRequest` waits for the request to reach the pending barrier after the first `Authorize` decision.
- `RevokePeerGrant`, `DowngradeRole` or `LookupUnavailable` changes the corresponding reference while approval is suspended.
- `GrantApproval` releases the pending barrier and waits for the granted barrier.
- `AuthorizeAndExecute` releases the granted barrier and joins the request. The control checks only before approval and writes once. The [wrapper](../../capability/src/implement.ts) checks again and returns `AuthorizationDenied` with zero writes. Only the final execution count diverges from the weaker trace.

On 2026-12-16 all three replays returned success against the old wrapper and failed the refusal assertion. With the second check, revocation and downgrade return `forbidden` and lookup failure returns `unknown-fail-closed`. The [projection tests](../../capability/test/authorization.test.ts) also cover lost authentication, unchanged authority and refusal before a prompt across HTTP, RPC, MCP, CLI and Code Mode.

## Baseline bounds and assumptions

- One caller starts at most one request against one resource. The handler runs at most once. Execution and denial end the request.
- Four initial roles and two grant states give eight initial states. The roles are owner, internal member, external collaborator and unauthenticated.
- A request selects a session, HTTP or MCP surface independently of its credential. Credentials are session, local JWT, federated JWT and OAuth.
- Four invocations cover reading, posting, inbox delivery and inbox reading. Two policy changes cover grant mutation and policy administration.
- A grant can be revoked once. The grant revision starts at zero and reaches at most one. A downgrade followed by removal can advance the membership epoch from zero to two.
- A lookup starts known and may become unavailable or recover repeatedly during the request. Checking requires a known lookup. The final decision consults the lookup again.
- The owner can change authority while the request is cached or checked. The final decision and handler entry form one atomic step. Token refresh reads the current role and records its epoch in one step.
- A refresh requires a known lookup, an authenticated role and a changed epoch. The refreshed token has its own invariant. The original request keeps its cached role.
- Terminal states are intentional. The configurations disable deadlock checks and make no progress or fairness claim.

A decision intersects the role, credential and grant permissions. An owner has all actions, an internal member has invocations, and an external collaborator can read and deliver to an inbox. An unauthenticated caller has no actions.

Only a local JWT permits inbox reads or policy changes in this model. Revoking the grant removes invocation rights. Policy changes still require the owner role and local JWT. Every execution requires a fresh snapshot, even for a policy change.

## Baseline invariants

- `TypeOK` bounds the fields, request phases, counters and cached values.
- `DenyZeroExecutions` requires zero handler entries after a denial.
- `NoInvokePolicyEscalation` requires an owner with a local JWT for a policy change. A session credential cannot read the inbox.
- `NoStaleRevocationExecution` requires the cached grant revision and membership epoch to match their current values at execution.
- `RoleDowngradeNeverWidens` limits a token at the current epoch to actions its holder's current role permits.
- `UnknownFailsClosed` requires zero executions when the lookup is unknown. The model retains lookup status separately from the request outcome.
- `SurfaceEquivalence` compares each terminal outcome and execution count with the shared decision. Every modeled surface must agree for the same facts.

## Weaker baseline configurations

Each configuration disables one assumption and checks one invariant. Counts stop at the first violation. The suite requires a named invariant violation and a nonempty trace for each case.

- [StaleRevocation](AuthorityBoundaryStaleRevocation.cfg) disables `EnforceRevocationCheck`. The owner revokes the grant after the check. The cached write executes at revision one, breaking `NoStaleRevocationExecution` after 5,556 distinct states.
- [RoleDowngradeWidens](AuthorityBoundaryRoleDowngradeWidens.cfg) disables `RefreshNarrows`. A refresh stamps the new epoch on the old member role. This breaks `RoleDowngradeNeverWidens` after 2,467 distinct states.
- [UnknownAllows](AuthorityBoundaryUnknownAllows.cfg) disables `FailClosedOnUnknown`. The lookup fails after the check and the write executes. This breaks `UnknownFailsClosed` after 5,563 distinct states.
- [InvokeEditsPolicy](AuthorityBoundaryInvokeEditsPolicy.cfg) disables `SeparatePolicyEdit`. A member with read access changes a grant. This breaks `NoInvokePolicyEscalation` after 2,509 distinct states.
- [SurfaceBypass](AuthorityBoundarySurfaceBypass.cfg) disables `UniformSurfacePdp`. The session surface refuses an inbox read that MCP would allow. This breaks `SurfaceEquivalence` after 2,497 distinct states.

## Baseline action map

The [replay test](../test/authority-boundary-spec.test.ts) runs a request fiber and an owner fiber. A synchronized reference holds the current grant, role, token and versions. A separate counter records writes. The request keeps a snapshot across pauses.

- `Init` maps to `makeAuthority` for the two traces. Both start with an active grant, an internal member and zero versions.
- `StartRequest` releases the request fiber in `startRace`. It takes a snapshot with `authority.read` and pauses before the check or refresh.
- `CheckRequest` releases the check barrier. The request evaluates the cached write permission in `execute` and waits at the commit barrier.
- `RevokePeerGrant` releases the owner to run `revoke`. It clears the grant and advances the revision before the driver resumes the request.
- `DowngradeRole` releases the owner to run `downgrade`. It changes the member to an external collaborator and advances the epoch.
- `AuthorizeAndExecute` releases the commit barrier. The guarded `execute` checks current authority and counts the write under the same lock.
- `RefreshToken` releases the commit barrier for `refresh`. The guarded update uses the current role and epoch together.
- `RemoveWorkspaceMember` changes the role to unauthenticated and advances the epoch. `LookupUnavailable` and `LookupRecovers` change the lookup status. The baseline replay omits these three transitions.

The [replay driver](../../spec/src/replay.ts) uses `makeBarrier` and Effect `Deferred` values to control the schedule. At each step, `replayTrace` compares the grant, role, versions, token and write count with the trace. It also checks the initial state. The driver joins each writer before observing its completed change.

The unguarded runs reproduce both traces. The guarded runs first diverge at the last step. Revocation leaves zero writes instead of one. Refresh records the collaborator role at epoch one.

The downgrade trace ends at refresh with zero writes in both runs. A separate `probeToken` then attempts a member write. Only the unguarded token permits it. Two controls check that an unchanged grant and an unchanged role still permit a write.

## Baseline guard flips

The suite locates each guard exactly once and changes it in memory. [onlyInvariant](../../spec/src/helpers.ts) isolates the named invariant so another failure cannot satisfy the test. Each change produced a nonempty trace on 2026-12-15. The type bound has no flip.

- Count a handler entry on denial. `DenyZeroExecutions` fails after 2,497 distinct states.
- Force the cached branch of `Decision`. `NoStaleRevocationExecution` fails after 5,556 distinct states.
- Keep the old token role on refresh. `RoleDowngradeNeverWidens` fails after 2,467 distinct states.
- Accept an unknown lookup. `UnknownFailsClosed` fails after 5,563 distinct states.
- Give session credentials the local JWT permissions. A session inbox read breaks `NoInvokePolicyEscalation` after 2,641 distinct states.
- Allow HTTP requests regardless of the decision. `SurfaceEquivalence` fails after 2,785 distinct states.

On the same date, removing the freshness check and copying the cached token role in the Effect harness broke both guarded replays. Each followed the entire failing trace. Restoring both guards let all 14 tests pass.

## Limits of the evidence

Both models treat the final decision and handler entry as one step. The wrapper asks the policy for current authority immediately after approval. Freshness depends on the policy implementation. The wrapper holds no lock across handler entry or later writes. Only the baseline replay checks and writes under one lock.

The [authority matrix](../../capability/src/authority-matrix.ts) distinguishes resources, scopes and surface restrictions. Its policy differs from these simplified permissions. For example, a collaborator can have permission to post on a specific resource.

The replays test in-memory state transitions. They do not exercise token issuance or deployed storage. The models leave caller-visible failure reasons, excluded routes and external effects outside its bounds.
