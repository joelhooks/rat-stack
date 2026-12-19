# The authority boundary model

A request reads a grant. The owner revokes it before the handler runs. Can the request still write?

[AuthorityBoundary.spock](AuthorityBoundary.spock) checks that race and a second one where a token refresh overlaps a role downgrade. It also checks refusal, policy changes, missing evidence and decisions across three surfaces. [AuthorityBoundaryApproval.spock](AuthorityBoundaryApproval.spock) checks whether authority still permits a write after a person approves it. Both models check safety for [laws 1 through 3](../../../SPEC.md#3-conditional-conformance-laws-v01).

## Run it

```sh
pnpm turbo run build --filter=@rat-stack/spec --filter=@rat-stack/capability --summarize
pnpm --filter @rat-stack/core test test/authority-boundary-spec.test.ts
packages/spec/node_modules/.bin/spock check packages/core/spec/AuthorityBoundary.spock --model safe --exact
packages/spec/node_modules/.bin/spock check packages/core/spec/AuthorityBoundaryApproval.spock --model safe --exact
```

Spock 0.18.0 generated 23,336 states for `AuthorityBoundary` and reached 12,968 distinct states at depth 9. All six invariants held. `AuthorityBoundaryApproval` generated 44 states and reached 32 distinct states at depth 6. All three invariants held.

The [suite](../test/authority-boundary-spec.test.ts) requires both searches to finish with exactly 12,968 and 32 distinct states respectively. A smaller search can mean that a transition became unreachable. A `notChecked` result from the [Node checker](../../spec/README.md) fails the test.

The [induction suite](../test/protocol-proofs-spec.test.ts) proves both sets of invariants for every step of one request. The baseline tracks execution phase and revision order. The approval proof checks the terminal write count against current permission. Neither proof expands the roles, operations or surfaces in the model.

## Approval wait

The companion model follows one member post. Its eight initial states combine an active or inactive grant, a member or collaborator role and a known or unknown lookup. Only a member with an active grant and a known lookup reaches `ApprovalPending`. During the wait, each of the three facts can change once, in any order. Approval moves the request to `ApprovalGranted`. The final decision either enters the handler or denies the request. Both outcomes are terminal. This check covers successful approval only.

Sum types constrain the phases and authority facts. Each weaker model sets `RECHECK = false` and checks one rule.

| Model | Required at handler entry | Change while pending |
| --- | --- | --- |
| `NoExecutionAfterRevocation` | Active grant | Grant revoked |
| `NoExecutionAfterDowngrade` | Member role | Role reduced to collaborator |
| `UnknownFailsClosed` | Known lookup | Lookup unavailable |

### Approval action map

The [replay](../test/authority-boundary-spec.test.ts) drives each five-state trace twice. `startApproval` forks the request. The replay fiber owns authority changes. Two [Deferred barriers](../../spec/src/replay.ts) inside `Approval.approve` let the driver observe each phase without a timer.

- `init` starts each failing trace with a member, an active grant, a known lookup and zero writes.
- `authorize_request` waits for the request to reach the pending barrier after the first `Authorize` decision.
- `revoke_peer_grant`, `downgrade_role` or `lookup_unavailable` changes the corresponding reference while approval is suspended.
- `grant_approval` releases the pending barrier and waits for the granted barrier.
- `authorize_and_execute` releases the granted barrier and joins the request. The control checks only before approval and writes once. The [wrapper](../../capability/src/implement.ts) checks again and returns `AuthorizationDenied` with zero writes. Only the final execution count diverges from the weaker trace.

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

- `deny_zero_executions` requires zero handler entries after a denial.
- `no_invoke_policy_escalation` requires an owner with a local JWT for a policy change. A session credential cannot read the inbox.
- `no_stale_revocation_execution` requires the cached grant revision and membership epoch to match their current values at execution.
- `role_downgrade_never_widens` limits a token at the current epoch to actions its holder's current role permits.
- `unknown_fails_closed` requires zero executions when the lookup is unknown. The model retains lookup status separately from the request outcome.
- `surface_equivalence` compares each terminal outcome and execution count with the shared decision. Every modeled surface must agree for the same facts.

## Weaker baseline models

Each model inherits `..safe;` and sets one `BUG`. The suite requires the invariant named by `expect` to fail with a nonempty trace.

- `StaleRevocation` uses the cached grant after revocation.
- `RoleDowngradeWidens` stamps a new epoch on the old member role.
- `UnknownAllows` permits execution after a lookup fails.
- `InvokeEditsPolicy` lets a member change a grant.
- `SurfaceBypass` permits an MCP request that the shared decision denies.

## Baseline action map

The [replay test](../test/authority-boundary-spec.test.ts) runs a request fiber and an owner fiber. A synchronized reference holds the current grant, role, token and versions. A separate counter records writes. The request keeps a snapshot across pauses.

- `init` maps to `makeAuthority` for the two traces. Both start with an active grant, an internal member and zero versions.
- `start_request` releases the request fiber in `startRace`. It takes a snapshot with `authority.read` and pauses before the check or refresh.
- `check_request` releases the check barrier. The request evaluates the cached write permission in `execute` and waits at the commit barrier.
- `revoke_peer_grant` releases the owner to run `revoke`. It clears the grant and advances the revision before the driver resumes the request.
- `downgrade_role` releases the owner to run `downgrade`. It changes the member to an external collaborator and advances the epoch.
- `authorize_and_execute` releases the commit barrier. The guarded `execute` checks current authority and counts the write under the same lock.
- `refresh_token` releases the commit barrier for `refresh`. The guarded update uses the current role and epoch together.
- `remove_workspace_member` changes the role to unauthenticated and advances the epoch. `lookup_unavailable` and `lookup_recovers` change the lookup status. The baseline replay omits these three transitions.

The [replay driver](../../spec/src/replay.ts) uses `makeBarrier` and Effect `Deferred` values to control the schedule. At each step, `replayTrace` compares the grant, role, versions, token and write count with the trace. It also checks the initial state. The driver joins each writer before observing its completed change.

The unguarded runs reproduce both traces. The guarded runs first diverge at the last step. Revocation leaves zero writes instead of one. Refresh records the collaborator role at epoch one.

The downgrade trace ends at refresh with zero writes in both runs. A separate `probeToken` then attempts a member write. Only the unguarded token permits it. Two controls check that an unchanged grant and an unchanged role still permit a write.

## Baseline guard flips

The suite locates each guard exactly once and changes it in memory. A temporary `mutation` model inherits `..safe;` and selects one invariant. Each change must produce a nonempty trace for that invariant.

- Count a handler entry on denial. `deny_zero_executions` fails.
- Force the cached branch of `decision`. `no_stale_revocation_execution` fails.
- Keep the old token role on refresh. `role_downgrade_never_widens` fails.
- Accept an unknown lookup. `unknown_fails_closed` fails.
- Give session credentials the local JWT permissions. A session inbox read breaks `no_invoke_policy_escalation`.
- Allow HTTP requests regardless of the decision. `surface_equivalence` fails.

On 2026-12-15, removing the freshness check and copying the cached token role in the Effect harness broke both guarded replays. Each followed the entire failing trace. Restoring both guards let all 14 tests pass.

## Limits of the evidence

Both models treat the final decision and handler entry as one step. The wrapper asks the policy for current authority immediately after approval. Freshness depends on the policy implementation. The wrapper holds no lock across handler entry or later writes. Only the baseline replay checks and writes under one lock.

The [authority matrix](../../capability/src/authority-matrix.ts) distinguishes resources, scopes and surface restrictions. Its policy differs from these simplified permissions. For example, a collaborator can have permission to post on a specific resource.

The replays test in-memory state transitions. They do not exercise token issuance or deployed storage. The models leave caller-visible failure reasons, excluded routes and external effects outside its bounds.
