# Hit every surface, and give every way in a way out

**Applies when:** finishing a capability, feature, flag, or any change that a person or agent reaches.

The usual defect is a change that works on the path you tried and is missing everywhere else. Before you call the work done, walk this list and report which entries applied and which you skipped, with a reason:

- **Projections.** Name each surface the contract reaches: CLI (`toCommand`), HTTP and OpenAPI (`toHttpApi`), MCP (`toToolkit`), RPC (`toRpc` and the browser's `toRpcGroup`), code mode (`toCodeMode` and the site's `execute`), and WebMCP (`toWebMcp`). Call it through each one you claim. Returning a projection object proves nothing.
- **Lists.** A capability reaches a surface only through the tuple that composition reads: core's `capabilities`, the CLI's `surfaces.ts` and `learn-surfaces.ts`, and the site's `readerCapabilities`, `contentCapabilities`, `capabilities` and `authenticatedCapabilities`. Each tuple is a decision. The sandbox's list is a security boundary, so read `SECURITY.md` before adding to it.
- **Principals.** Decide what an anonymous visitor, an agent over MCP, a code-mode program and an operator can each do with it. "Not reachable here" is a valid decision; an accidental one is not.
- **Browser.** A browser feature renders on the server and in the browser and hydrates. Check the hydrated page, not only the server HTML.
- **Reverse states.** Every way in needs a way out and a way to see it:
  - a create needs a delete, an expiry, or a written reason it is permanent;
  - a subscribe needs an unsubscribe;
  - a flag climb needs an off, and the off must not wait on approval;
  - an approval or grant needs a revoke;
  - a deploy needs a rollback;
  - a queued item needs a way to drop it.

  Each state needs a read that shows it. A one-way door is a bug.

- **Removal.** [Keep or cut](/skills/keep-or-cut) must still delete the surface cleanly.
- **Docs.** Fix any system page, skill, README or `AGENTS.md` line the change makes wrong, and add nothing else.

**Why:** One contract keeps the schemas from drifting, but it does not register itself in every list, and it cannot add the reverse operation for you. Those gaps pass every test written for the path that was tried.

**Example:** Flags climb only through `flip_feature_flag` with approval, and flipping off bypasses approval but stays audited (`packages/core/src/flag-contracts.ts`). Interest intake has `unsubscribe` beside its join routes (`apps/site/src/interest/`).

**Held by:** `rat-stack-boundaries/no-hand-rolled-surface`; `add-a-capability`, steps 3 to 5; the cold-clone acceptance, which calls a new capability through CLI, HTTP, MCP and code mode; review for the report above.

**Prior art:** Adapted from the "Hit every surface" list in t3code's `AGENTS.md` (MIT, see `PROVENANCE.md`).
