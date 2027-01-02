# Agent instructions

For a non-trivial task, start with `skills/rat-stack-mode`.

This file is the repo law for agents and contributors. It holds commands, validation rules, architecture constraints, and project stop rules. Read `VISION.md` for intent before planning substantial work. `VISION.md` does not override this file. Pi sessions also load `.pi/APPEND_SYSTEM.md` and the repo-local extension `.pi/extensions/project.ts`.

## Worker autonomy ladder

A worker acts at the lowest rung that applies. Climb only when the rung below does not cover the step.

- **0 — Do it**: Fix your own red CI, failing hook, or stale git snapshot. Arm a wait watch. Read, edit, and test inside your write scope.
- **1 — Do it and report**: Commit on your branch. Tighten a test. Edit docs or the Brain. Report what changed and which checks ran.
- **2 — Ask the desk or owner**: A choice that changes scope, a guarantee, or the design, where the repo does not decide.
- **3 — Owner sign-off**: Everything in "Needs owner sign-off" below.
- **Never — Do not do this**: `--no-verify` or any hook bypass. Merging or deploying as a worker. Force-pushing. Secrets or customer data in a PR.

At rung 2 or 3, ask one question with a recommendation. Keep doing independent work while you wait. Red CI is work, not a question: reproduce it, fix it, and push.

Never end a turn "waiting" without a wake. Procedure: `skills/rat-stack-mode/principles/own-your-wait.md`.

## Boundaries and sign-off

A child project replaces this section on day one with its own boundaries. This section names changes agents may make directly and changes that need owner approval.

`SECURITY.md` names the principals, what counts as a real finding, what is intended, and how to rank severity. Read it before a security audit or triage.

- Safe by default: adding a capability in `packages/core` and wiring it into `capabilities`; new or tightened tests; a targeted diagnostic override with a written reason; README, AGENTS.md, and `.brain/` edits; tightening a lint rule; removing a surface by following Keep or cut; adding or changing a dependency at an exact pin, once a cold `pnpm install --frozen-lockfile` and the full gate pass; any change under `apps/infra`, and `pnpm infra:deploy` once `pnpm infra:plan` shows only the intended diff and the gate passes, followed by `pnpm site:smoke`.
- Needs owner sign-off: any edit to `oxlint.config.ts`, the diagnostics map in `tsconfig.base.json`, `lefthook.yml`, or `scripts/vcs-command-policy.js` that loosens the fence; `pnpm infra:destroy`, and a deploy whose plan replaces or deletes a resource; widening sandbox permissions or adding a runtime that reaches the network; exposing `serve` or `mcp` beyond localhost; vendoring a package as a `file:` tarball; deleting `.agent_sources/` or `vendor/`.

## Fence (cheating is uncomfortable)

Why lives in `AGENTS.md` / `VISION.md`. The stack and hooks are the enforceable fence. Fence wins over prose.

- Lefthook pre-commit checks and tests a private checkout of the Git index. Turbo selects changed workspaces and their dependents against `HEAD`, always runs root lint, and runs the full graph when shared root inputs change. CI, the manual `pnpm turbo run check test build --summarize` gate, and ship scripts still run the whole repo. `check` runs `effect-tsgo tsrs`; floating Effects and warning-level Effect diagnostics fail.
- After validation, the hook prunes its own Turbo cache (7 days since last use, then oldest first to 10 GiB; see `RAT_PRECOMMIT_CACHE_MAX_*` in `.env.schema`) and keeps the newest 50 receipts plus all receipts from the last 7 days. It leaves `TURBO_CACHE_DIR` overrides alone and writes pruning warnings to the run receipt’s `retention.log` without holding up the commit.
- Agents must not use `git … --no-verify` (or equivalent hook bypass)
- Blocked by: Pi `.pi/extensions/git-interceptor`, Cursor `.cursor/hooks.json`, Claude Code `.claude/settings.json`
- Policy source: `scripts/vcs-command-policy.js`

If a hook fails, fix the failure. Do not disable the fence.

## Source control

Preserve existing work. Inspect status before editing, stage only files changed for the current task, and do not commit generated output, secrets, or populated `.agent_sources/github.com/` trees. Use the repository's existing source-control tool; do not initialize or migrate one without approval. Never pass `--no-verify` to git.

**Land through Caboose. Never merge to `main` yourself.** Main takes PRs only when `checks` passed on an up-to-date branch, so direct merges from parallel sessions keep knocking each other behind. Caboose, the fleet merge train, composes main with each PR, runs `checks` on that, and merges in order (Joel, 2026-12-22: "no merge queue is enterprise only and we have caboose"). When your PR's `checks` are green, mail `ratstack/ratstack-desk` over Rat King with the PR number and its full head sha. The desk reviews it and sends Caboose the GO. Do not run `gh pr merge`, `shitrat merge-pr` or the GitHub merge button on this repo, and do not keep syncing a PR with main just to merge it.

- When `.brain/data/git-snapshot.json` conflicts on a merge, run `pnpm install --frozen-lockfile`, then regenerate it with `pnpm git-snapshot`; never pick a side.
- Full-history checkouts derive Git-backed content history directly from Git. A committed snapshot that is behind the checkout is ignored for those reads, so merges, deploys, hooks, and fresh full clones do not need a snapshot refresh commit.
- Shallow and historyless checkouts keep using the committed snapshot. They fail with a clear missing-entry fence when the file cannot supply a required query or source.
- Regenerate the committed snapshot when changing the content inputs it records, so shallow and historyless builds remain equivalent to full-history builds.

The repository’s `public-allow.json` tells the public-push guard that `.brain/` is public content here, because the site is built from it. A child project owns that file: narrow or delete it the day its `.brain` holds anything that isn't meant to be public.

## Commands

- **`pnpm install`**: Install workspace dependencies
- **`pnpm sources:fetch`**: Import missing pinned code objects once before the first gate; generation stays local-only
- **`pnpm dev`**: Run `apps/web` under `vite dev` through portless at `http://rat-stack.localhost:1355` (worktrees get their own prefix); `portless list` shows the route
- **`pnpm check`**: Typecheck, verify formatting, and run type-aware linting
- **`pnpm lint`**: Type-aware lint plus format check only; `turbo run check` runs this once at the root as `//#lint`
- **`pnpm fix`**: Apply Oxfmt and safe Oxlint fixes
- **`pnpm test`**: Build and run the Vitest suite once
- **`pnpm --filter <package> exec vitest run --changed`**: Vitest inner loop while iterating. `--changed` runs tests affected by uncommitted changes, `--changed origin/main` covers the whole branch, and `--since-last-run` (Vitest 5.1+) runs tests whose recorded dependencies changed since they last ran, plus last run's failures; the record lives in `node_modules/.vite/vitest/`. The full gate still runs before committing and shipping, and CI and the gate always run everything; never add these flags to CI, hooks or the gate
- **`pnpm build`**: Compile package outputs
- **`pnpm typecheck`**: TypeScript and Effect checks with `effect-tsgo tsrs` for workspaces and root scripts
- **`pnpm typecheck:tsc`**: Patched `tsc` for workspaces and root scripts; runs at checker bumps, not in CI
- **`pnpm typecheck:fast`**: Fast feedback in seconds; no Effect diagnostics; `pnpm check` is still the gate
- **`pnpm typecheck:parity`**: Compare `effect-tsgo tsrs` and patched `tsc` errors and exit verdicts, including `TS377xxx`; also compare plain tsrs with Effect-only codes excluded
- **`pnpm bump:checkers`**: Bump both checker pins to npm latest after the release-age window, install without scripts, patch `tsc` again, report whether the bundled and plain tsrs versions match, and run both parity pairs; never commit or push
- **`pnpm vendor:agent-sources`**: Shallow-clone mirrors for Effect, effect-solutions, XState, Alchemy, and Better Auth
- **`pnpm infra:plan`**: Preview the Alchemy Stack diff without applying
- **`pnpm infra:deploy` / `pnpm infra:destroy`**: Apply or tear down the Stack (asks for approval)
- **`pnpm exec lefthook install`**: Install git hooks (also via `prepare`)
- **`pnpm turbo run check test build --summarize`**: Required validation before claiming a change is ready; leaves a Turbo run summary
- **`pnpm turbo:summary --surface local`**: Print one safe JSON line per `.turbo/runs/*.json` artifact; surfaces are `pr`, `main`, `nightly`, and `local`

Turbo and our `alchemy-turbo-cache` cartridge are core CI/CD infrastructure. Every CI/CD path must run its build, check, and test work through Turbo. Every invocation must leave a summary: pass `--summarize` or set `TURBO_RUN_SUMMARY=true`. PR/main CI and the uncached nightly publish the JSONL cache story in the job summary and alongside raw run artifacts. Deploy and local callers must currently enable summaries themselves. Only the CI `main` job, guarded by `github.event_name == 'push' && github.ref == 'refs/heads/main'`, and the nightly `checks` job, guarded by `github.ref == 'refs/heads/main'` for scheduled and manual runs, may use `environment: turbo-cache-writer`. Restrict that GitHub Environment to the `main` branch and store `TURBO_TOKEN` there. Reference it only on the step that runs Turbo. Pull requests run in the separate `checks` job, the required status check, which never references the writer: GitHub sends every secret a job references to its runner. It runs with `secrets.TURBO_READER_TOKEN` and `TURBO_CACHE=local:rw,remote:r`, so it reads and verifies signed artifacts but cannot upload them; with an empty reader secret it uses only the local cache. `packages/core/test/workflow-credentials.test.ts` checks every workflow: top-level `permissions` must be exactly `contents: read`, no secret may sit in workflow or job `env`, and every `uses:` must be pinned to a commit SHA or image digest. Only the two writer jobs may set a remote-write `TURBO_CACHE` or reference `TURBO_TOKEN`. Other jobs may name only `TURBO_READER_TOKEN` and `TURBO_REMOTE_CACHE_SIGNATURE_KEY`. Dynamic secret reads and forwarding `secrets:` or `with:` to called workflows are forbidden. Only the `npm` publish job on `ratstack-v*` tags can add `id-token: write`. Main CI requires `on.push` to be exactly `branches: [main]` and the main-push guard. Deploy, local and agent gates will take the same read-only token (`pnpm turbo-cache:token --role reader`) with `TURBO_CACHE=remote:r`; see `packages/turbo-cache/README.md`. That wiring is not implemented yet.

The desk tracks cache hit rate, task durations, and wall time across content-only changes, package changes, and no-op reruns. Use the same command, concurrency, and cache conditions before and after a change. Keep failed runs in the evidence; report retries separately. Telemetry warns on missing or unsupported artifacts and never changes the check result. It adds no storage service.

Run `pnpm fix` only when you intend to rewrite files. Finish with `pnpm turbo run check test build --summarize`.

## Deploy

Follow [ship](/skills/ship) and `skills/ship/references/project.md` for deployment commands, approval, checks, and recovery.

## Release the ratstack package

- `.github/workflows/ratstack-publish.yml` publishes `ratstack` to npm with trusted publishing (OIDC). No npm token exists in the repo or its secrets.
- Bump `apps/cli/npm/ratstack/package.json` and `apps/cli/src/version.ts` together. The e2e test fails when they differ.
- Merge to `main`, then push the tag `ratstack-v<version>` on that merged commit. The workflow refuses a tag that does not match the version or is not on `main`.
- The workflow runs the full gate, then `npm publish` from `apps/cli/dist/npm`. npm adds provenance.
- The npm package settings name this repo, `ratstack-publish.yml`, and the `npm` environment as the trusted publisher. Changing the workflow filename breaks publishing.

## Project law

A child project replaces this section on day one with its own product rules. These rules describe the rat-stack template, not the product in a clone. Keep durable product intent in `VISION.md`.

- One contract, every surface. For Alchemy Domain models, follow the durable-state rule below: the model's Api is its contract. Elsewhere, define schemas and metadata with `defineContract`; bind a server-side handler with `implement` and add the capability to `capabilities`. CLI, HTTP, MCP, RPC, code mode, and WebMCP are projections in `packages/capability`. Do not add a command, route, or tool handler that bypasses its contract.
- Hit every surface. Before calling a capability, feature, or flag done, report which projections, capability lists, and principals it reaches, and give every way in a way out: a create needs a delete or expiry, a flag climb needs an off. Checklist: `skills/rat-stack-mode/principles/hit-every-surface.md`.
- Schemas are the contract. Input, output, and failure are Effect `Schema`; JSON Schema, OpenAPI, and the code-mode declarations are derived from them, never hand-written.
- Durable state belongs to Alchemy Domain. State that outlives a request and has rules about allowed changes lives in a Domain model. Its aggregates, sagas, and atomic commits own that lifecycle. Its Api is the contract, and Domain's own HTTP, MCP, and CLI projections are its surfaces. A model never duplicates its aggregate in XState, and its Api never gets a second hand-rolled capability layer. Existing systems move to this rule when explicitly scoped; it does not authorize incidental migrations.
- In-process lifecycles are machines. Finite modes, retries, and cancellation inside one process live in XState machines started with `createEffectActor`; side effects live in declared `createEffectLogic` actors, never inline. Durable lifecycles follow the Alchemy Domain rule above.
- The sandbox is a surface, not a bypass. Anything reachable from a code-mode program must be a capability and goes through that capability's schemas and handler.
- Gardener rule: add a lint rule before cleaning up a bad pattern. Prefer shrinking lint baselines; growth is allowed with a one-line reason in the PR. The routine is `skills/gardener`; before simplifying or replacing a design, run `skills/uncomplect`.
- Refresh peers, versions, and tiers after every bump of Effect, Alchemy, XState, or `@xstate/effect`. On every gardener pass, refresh peers whose checked date is more than 14 days old. Report stale dates; they never block other gardener work. The repo-native `skills/gardener` pass owns the peers refresh through `skills/find-peers`: check default-branch manifests or lockfiles, record exact versions and checked dates in `.brain/data/peers.json`, and explain tiers with evidence. The content build reads our pins from manifests and filters/sorts that dataset into `.brain/resources/peers.mdfx`; never hand-edit generated entries. Drift is expected. Preserve every peer; show S through B in the main list and C through F in a collapsed Also seen list. Put the rubric and full ranking at the top of the report for feedback after shipping; no separate approval round is required.
- No mocks. Use real in-memory Layers, a scripted `HttpClient` for the wire, and fake clocks. Use `vi.fn()` and `vi.spyOn` only to watch. Enforced by `anti-slop/no-module-mocking` and `landmines/no-test-doubles`.
- Tautological tests considered harmful.
- Change-detector tests considered harmful.
- Do not create regression tests for bug fixes without a genuine gap in behavior testing. Fix proof is not a permanent test: every fix needs proof, and zero new tests is a valid outcome. The keep bar is in `skills/test-behaviour`.
- Prefer property and model tests over example tests. A domain rule is an `it.prop` over Effect `Arbitrary` inputs; domain histories use generated commands and an independent model. Keep example tests for seams. Plant a bug before trusting a new property: it must fail. Domain history reference: `packages/events/test/`.
- For finite XState machine walks, use the installed `xstate/graph` path functions with concrete event payloads (including invoke results where needed), an explicit traversal bound, and a stopping rule where appropriate. Until `@statelyai/test` accepts Vitest 5, `xstate/graph` is the fallback: use `getShortestPaths`, `getSimplePaths`, or `getPathsFromEvents`. The [v5 Stately graph guide](https://stately.ai/docs/xstate/v5/graph) shows `createTestModel` in `xstate/graph`; v6 exposes it and `testPaths` in the official `@statelyai/test` package, the new name of `@xstate/test`. The [published test package manifest](https://unpkg.com/@statelyai/test@2.0.0-beta.9/package.json) requires XState ^6.0.0-beta.13, which our XState `6.0.0-beta.15` pin meets. The blocker is its optional Vitest peer, which accepts only Vitest 3 or 4, while the [published Effect harness manifest](https://unpkg.com/@effect/vitest@4.2.2/package.json) requires Vitest `>=5.0.0 <6.0.0`. Keep Vitest `5.1.2`; do not override the peer or downgrade the harness. Replay generated routes against a scoped `createEffectActor` in `it.effect` or `it.effect.prop` with independent assertions. Shortest paths can omit loops and alternate routes; keep bounded histories and real-actor checks for behavior paths do not prove, such as cancellation, invoked effects, or late events. Reference: `packages/core/test/inspect-machine.model.test.ts`.
- Errors are part of the interface. Name the failure, keep its source context, say how to fix it, and fail at the boundary. Fence messages (lint rules, content-build violations, startup failures, deploy refusals, the VCS policy) read `<what>. <why>. Fix: <step>`, and the step names a command, file, or replacement in a code span; `packages/core/test/fixtures/fence-message.ts` is the grammar the fence-message tests check. Build-time code references accumulate every independent failure before emitting assets; drift is a warning, never a fallback.
- Every service operation is a span: `Effect.fn("Owner.operation")`, or `Effect.fnUntraced` where a span adds nothing. The fence is `effectFnOpportunity` with `effectFn: ["inferred-span", "untraced"]` in `tsconfig.base.json`, so a plain function returning `Effect.gen` fails the typecheck; the default `["span"]` never fires. Principle: `skills/rat-stack-mode/principles/encode-lessons-in-structure.md`.
- Parent when the caller waits; link on push or fan-out. Background, batch and fan-out work starts its own root (`root: true`), links to the spans that caused it, and clears inherited request context, because a fan-out under one parent is unreadable and a background run otherwise hangs off a finished request. `privateTracer` drops links in production today, so tests assert the shape. Principle: `skills/rat-stack-mode/principles/parent-when-waiting-link-on-fan-out.md`.
- Telemetry is a tested contract. A span or diagnostic someone reads ships with a recording-Tracer test of its name (templates, never ids), its exact reason sequence, a failed span on refusal, and no secret or personal value in any attribute, so dropping it fails a test instead of surfacing in an incident. Principle: `skills/rat-stack-mode/principles/telemetry-is-a-tested-contract.md`.
- Alarm on what must balance. State each lifecycle's balance (started = closed + failed; delivered = closed) and alarm on the imbalance, because a duplicate or lost event can pass every unit test. The alarm never blocks. Principle: `skills/rat-stack-mode/principles/alarm-on-what-must-balance.md`.
- `packages/code-snippets` owns the build-only excerpt pipeline and ports; `/git` and `/shiki` are adapters. Worker graphs must contain neither code-snippets nor Shiki.
- No comments in code. `no-comments/no-comments` (`scripts/oxlint-plugin-no-comments.ts`) bans them, after Lauren Tan's Dune rule: agents copy comments, and a comment that explains a workaround spreads the workaround. Say it in a name, a type, a test, a commit message, or the Brain. Two kinds survive: tool directives, with the reason inline after `--`, and a one-line `SAFETY:` invariant above a type assertion. TypeScript's `@ts-expect-error`, `@ts-ignore`, and `@ts-nocheck` count as directives here; `typescript/ban-ts-comment` decides which may stay, so write `// @ts-expect-error -- <reason>`. `--fix` deletes prose, so move anything a comment knows into a name, a test, the commit, or the Brain before running it. Plain JS files keep JSDoc blocks made only of type tags (`@param {string} command`), because that is their type syntax; Ultracite's JSDoc description rules are off for the same reason. Credit for borrowed code lives in `PROVENANCE.md`.
- Diagnostic overrides are targeted and explained: `// @effect-diagnostics-next-line <rule>:off -- <reason>`. File-level overrides exist only at projection boundaries (`packages/capability/src/to-toolkit.ts`, `packages/capability/src/to-code-mode.ts`, `packages/capability/src/to-rpc.ts`) and in process-spawning test files.
- Lint overrides follow the same rule: `// oxlint-disable-next-line <rule> -- <reason>`. Every type assertion carries a one-line `SAFETY:` comment naming the invariant it relies on. `unicorn/throw-new-error` is off because `Schema.TaggedError(...)` looks like a throw to it. Anti-slop overrides exist only where a type is erased on purpose (the projections in `packages/capability`, the sandbox RPC boundary, the lint plugin's AST walker); anywhere else, parse the value at its boundary with Effect `Schema`.
- `no-comments/directive-reason` (`scripts/oxlint-plugin-no-comments.ts`) enforces the reason: every `oxlint-disable*`, `eslint-disable*` or `@effect-diagnostics*` comment without text after `--` fails lint.
- Hot pink is the only accent. `--accent` (#ff1493) marks borders, rules and focus rings; `--accent-text` (#c8006e, 5.7:1 on white; #ff69b4, 6.6:1 on the dark page #181825) is the only pink text. Use it for at most one thing per screen, plus focus. News chrome uses no pink. The allowed selectors cover `:focus-visible` and copy controls; links, headings, tables and tier cells never use it. `apps/site/test/accent.test.ts` holds the allowed selectors.
- Pins stay exact. `pnpm check:release-age-exclusions` rejects exact-version exceptions once the release-age window ends. An unpublished vendored tarball still needs a matching exception and a removal rule in `vendor/README.md`.

## Stack contract

Workspace `package.json` files declare the pinned stack. [README.md](./README.md#what-is-in-the-stack) summarizes it. Keep dependencies exact. Repo-local config wins. Record drift instead of silently migrating the project.

- pnpm workspaces + Turborepo (`apps/*`, `packages/*`)
- Node `>=24.22.1` and pnpm `11.29.0`; do not replace pnpm with Bun or npm for installs
- Effect `4.2.2` and `@effect/platform-node` `4.2.2`. Every Effect package resolves to one runtime. Crypto lives in `effect/crypto/*`: `SecureRandom` and `Digest` replace the removed `effect/Crypto`, and `NodeServices` no longer provides them.
- XState `6.0.0-beta.15` for finite lifecycles, retries, cancellation, and resumability
- `@xstate/effect` `1.0.0-beta.7` bridges the two: machines run as scoped Effects via `createEffectActor`, side effects are declared `createEffectLogic` actors. `vendor/README.md` keeps the rules for the next unpublished pin
- [`mdfx` `0.3.6`](https://github.com/joelhooks/mdfx/tree/713c614d801f8a2dad4657188324f10337389926) is the build-only compiler for Lore, the site, and the `.svx` converter. Bump both manifest pins to the new built release commit for each version. No Worker imports it.
- Since 4.2.1, Effect marks `effect/ui`, `effect/ui/html`, and `effect/ui/kit` experimental. They can break in a patch release, so read the UI release notes on every bump. The dev-only timeline uses npm `@effect/ui-devtools` at the same exact version.
- Tailwind CSS and `@tailwindcss/vite` `4.3.5`, with `tailwind-merge` `3.7.3`, style `apps/web` on the existing CSS tokens. Keep the rat-stack stylesheet and skip Tailwind Preflight.
- Alchemy `2.0.0-beta.87` with the `@alchemy.run/cloudflare`, `@alchemy.run/drizzle`, and `@alchemy.run/sql` providers (Infrastructure as Effects) for every cloud resource; declared in `apps/infra/alchemy.run.ts`, authenticated through Alchemy profiles, never through env vars in this repo. `@alchemy.run/test` `2.0.0-beta.87` runs the Worker runtime tests
- TypeScript `7.1.2` in strict mode, patched by `@effect/tsgo` `0.79.0` in `prepare` so the Effect language service diagnostics in `tsconfig.base.json` fail `tsc`, not just the editor. Escape hatch for a real boundary: `// @effect-diagnostics-next-line <rule>:off` with a reason
- `effect-tsgo tsrs --noEmit -p tsconfig.json`, from `@effect/tsgo` `0.79.0`, runs `typecheck` and `check`. It reports TypeScript and Effect diagnostics together, for every file in the program. It runs its own binary, so an unpatched `node_modules` cannot make it pass. Keep `ignoreEffectWarningsInTscExitCode` false; that setting makes Effect warnings fail. Patched TypeScript `7.1.2` runs through `typecheck:tsc` and `typecheck:parity` on checker bumps (`pnpm bump:checkers`), not on every CI run. Report any checker disagreement.
- Plain tsrs `7.1.0` stays in `typecheck:fast`, targeting TypeScript `7.1.2`. It still has no Effect diagnostics; use `typecheck` or `check` for those.
- `@effect/vitest` `4.2.2` for every Effect test: `it.effect` and `it.layer(layer)`; `Effect.run*` and `ManagedRuntime.make` in test files are a lint error
- `@oxlint/plugins` `1.96.0` for the two typed lint rules in `scripts/oxlint-plugin-*.ts` and the vendored [anti-slop](https://github.com/dmmulroy/anti-slop) rules in `tools/oxlint/anti-slop/` (all generic rules plus the Effect group, at `error`). The copy is ours; `UPSTREAM.md` there says where it came from and how to take upstream fixes
- The MIT rules from Landmines live in `tools/oxlint/landmines/`, with no npm dependency. Retries and unsignaled polls now warn, like fixed sleeps and explicit timeouts. These two rules moved from error to warn on 2026-11-24 under fleet principle 3: “Limits alarm; they don't block”. Loosening any other fence rule still needs owner sign-off. For budgeted warnings, `pnpm check:landmines` enforces exact, reasoned entries and requires stale entries to be removed.
- Oxlint `1.96.0` with Ultracite `8.3.2`, Oxfmt `0.81.0`, and Turborepo `2.11.13`
- varlock `1.25.0`: declare every env var in `.env.schema`, never read `.env.local` directly, run `pnpm env:check` after schema edits

The base Effect plugin owns diagnostic severity. Child configs may add exact `allowedUnstableApis` and `allowedExperimentalApis` entries only for APIs warned about in that scope. Do not use subtree prefixes, copy severity maps, or set `ignoreEffectWarningsInTscExitCode` to true.

## Source-first Effect / XState work

Before writing, reviewing, or refactoring Effect or XState code, read the installed Effect package's `AGENTS.md` first, for example `packages/core/node_modules/effect/AGENTS.md`. It ships with the installed version, so it is never stale. Then follow the house style in [effect-style](/skills/effect-style), and inspect vendored source for the pinned versions. Populate mirrors:

```sh
pnpm vendor:agent-sources
# or
./scripts/vendor-agent-sources.sh --refresh
```

Inventory: `.agent_sources/README.md` is generated in the local source mirror and is not part of this repository.

- **Effect Schema, Context.Service, CLI**: `.agent_sources/github.com/Effect-TS/effect/`
- **Idiomatic Effect**: `.agent_sources/github.com/kitlangton/effect-solutions/`
- **XState**: `.agent_sources/github.com/statelyai/xstate/`
- **`@xstate/effect` (v6 Effect bridge)**: `.agent_sources/github.com/statelyai/xstate/packages/xstate-effect/` (`README.md`, `docs/`, `src/*.test.ts`)
- **Alchemy resources, Cloudflare, AWS**: `.agent_sources/github.com/alchemy-run/alchemy/` and https://alchemy.run/llms.txt

Refs are derived from the workspace pins, so bumping a package and re-running the script keeps them matched. The `pi-effect` tool reads the Effect mirror in place; it needs no link.

Mirrors are reference material, not runtime dependencies. Exclude them from typecheck, test, lint, and format. Do not vendor product-specific corpora in this template.

## Architecture

A child project replaces this section on day one with its own architecture. Record module boundaries, dependency direction, data ownership, and state-machine seams here. Link deeper docs instead of duplicating them.

- `rat-stack-boundaries/no-core-adapters` keeps provider adapters out of core. Core owns job-shaped ports; adapter packages implement them, and apps provide them at composition. `packages/subscriber-delivery` implements subscriber intake and confirmation; `packages/core/test/boundaries-rule.test.ts` checks the boundary.
- `rat-stack-boundaries/no-cross-layer-imports` enforces dependency direction: `apps/cli` → `packages/core` → `packages/capability` → Effect/XState. Packages do not import apps; `packages/capability` does not import domain code; `apps/infra` owns its Stack wiring. `core` owns shared contracts and the `inspectFile` handler; each capability's owner keeps its handler beside its data or infrastructure. Core depends on `capability` for `defineContract` and `implement`.
- `rat-stack-boundaries/no-browser-server-imports` applies to `apps/*/src/features/**` and `apps/*/src/client/**`. Browser modules may import only `@rat-stack/core/contracts`, `@rat-stack/capability/rpc-group`, and `@rat-stack/capability/web-mcp` from these packages; they cannot import handler modules. `rat-stack-boundaries/no-feature-transport` applies to `apps/*/src/features/**`.
- `rat-stack-boundaries/no-hand-rolled-surface` keeps `Rpc.make`, `RpcGroup.make`, `HttpApi*`, `Tool.make`, and `Toolkit.make` inside `packages/capability`; everything else projects contracts. The same rule reserves `registerTool` for `packages/capability/src/to-web-mcp.ts`. `rat-stack-boundaries/no-browser-globals-on-server` keeps `window`, `document`, `navigator`, and web storage in `apps/*/src/client/**` and `apps/*/src/features/**`.
- `rat-stack-patterns` (`scripts/oxlint-plugin-patterns.ts`): `contract-binding-matches-name` (`const searchContract = defineContract("search", …)`), `no-module-level-mutable-state` (module `let`/`var` in `apps/*/src` and `packages/*/src` leaks across Worker requests), `acquire-release-constructs-in-acquire-body` (build pools inside acquire, not before), `effect-try-needs-catch` (`Effect.try` and `Effect.tryPromise` take `{ try, catch }` with a named failure; it stands in for the `@effect/tsgo` rule `effectTryWithoutCatch`, which is off by default and not enabled here), `effect-ui-view-boundaries` (views in `apps/web/src/client`, `apps/web/src/features` and `packages/decision/src` need stable row keys and typed `.on` events), and `hoist-schema-compile` (warns when `Schema.decode*`, `encode*`, `is` or `asserts` runs on a schema built inside a function body in runtime `src`; the schema misses Effect's per-AST parser cache and compiles on every call. Hoist it to a module-level `const`; `pnpm check:landmines` budgets the rest).
- `packages/core/src/file-inspector.ts` is the reference service shape: a `Context.Service` class whose `make` captures its dependencies so its methods carry no requirements, with `static layer` beside it. `packages/core/src/config-service.ts` derives a service from Effect `Config` (production `layer` reads the ConfigProvider, `configLayer` takes parsed values for tests); `AppConfig` is the instance and mirrors `.env.schema`.
- `packages/core/src/inspect-machine.ts` is the reference shape for a lifecycle: the machine owns states, declared `createEffectLogic` actors own side effects and typed failures, `join` plus `Effect.orDie` hands the outcome back to Effect. `packages/core/src/contracts.ts` owns `inspectFileContract`; `packages/core/src/inspect-file.ts` implements it and registers the capability.
- Effect-backed machines start only under `createEffectActor`, never `createActor`. Only actions and actors declared in `setupEffect` contribute to the actor's requirements; the `xstate-effect/no-inline-effect` lint rule enforces the inline cases.
- `packages/capability/src`: `contract.ts` defines shared contracts; `implement.ts` binds typed handlers and adds approval requirements; `to-command.ts`, `to-http-api.ts`, `to-toolkit.ts`, `to-rpc.ts`, and `to-code-mode.ts` project implemented capabilities. `to-rpc-group.ts` builds the contract-only client group; `to-rpc.ts` derives the server group from those same contracts. `to-web-mcp.ts` registers browser tools from contracts and dispatches through a supplied RPC client. `catalog.ts`, `sandbox-service.ts`, and `sandbox-subprocess.ts` support code mode. `to-code-mode.ts` imports from `to-toolkit.ts`, so MCP is a prerequisite for code mode.
- Devtools are capabilities: `devtools(capabilities)` adds the `rat_*` capabilities, and a dev composition provides the recording layer from `devtoolsLayer()` through `CallWatch` (`@rat-stack/capability/call-watch`). `implement` reads that ambient reference once per call and surrounds the approval-gated handler, so denied calls are recorded too; the default is a no-op. `CallWatch` observes calls across projections without changing their capability lists. `aroundHandlers` stays as the explicit wrapper over one capability list. A write gate can use it to serialize and audit approval-gated writes. Both compose because `implement` reads `CallWatch` inside the handler that `aroundHandlers` wraps. The gate runs outside the recorder. `rat_call` dispatches through `invokerFor`, the same path code mode uses. Machines report through `watchActor` (`@rat-stack/capability/actor-watch`), a no-op `ActorWatch` reference that the recorder overrides; `rat-stack-patterns/watch-effect-actors` requires the call. `devtools(capabilities, { runAs })` records each call's identity and lets `rat_call` take `as`; the composition root passes `runAsPerson` from `@rat-stack/auth/devtools`, so devtools never imports auth. `rat-stack-boundaries/no-devtools-in-production` keeps `@rat-stack/devtools` and `@rat-stack/auth/devtools` in `apps/*/src/dev/**`, `apps/cli`, and tests, and keeps everything outside an app's `dev/` folder from importing it, so a deployed entry cannot reach `rat_call` or test people. `--devtools` binds `127.0.0.1` only. Plan and tool list: `.brain/archives/projects/rat-devtools.mdfx`.
- `apps/cli/src/surfaces.ts` and `apps/cli/src/learn-surfaces.ts` are the only places projections are instantiated; `learn-surfaces.ts` stays devtools-free because the published `ratstack` bin imports it. `apps/cli/src/command.ts` maps them to subcommands; `apps/cli/src/cli.ts` is the composition root that provides `FileInspector` and `NodeServices`, and `apps/cli/src/ratstack.ts` is the composition root for the `ratstack` bin. Both share `learn-layer.ts`.
- The [README's Keep or cut section](./README.md#keep-or-cut) lists what to delete per surface.

## Web feature blueprint

Use [`effect/ui/kit` primitives](/systems/ui-kit) for interactive UI instead of writing focus, keyboard, or ARIA behaviour by hand. Keep native controls when the browser already supplies the behaviour. Find components in [effectcn's `llms.txt`](https://www.effectcn.com/llms.txt) and copy them as written from `/components/<slug>.md`. Tailwind v4 maps their utilities to our CSS tokens. Keep the hot-pink rule; use named tokens instead of arbitrary colour utilities.

Use `/search` as the Effect UI example. `apps/web/src/features/app.ts` reads the Model and emits Messages with Effect UI's HTML builder. `apps/web/src/client/docs/` owns the schema-backed Model, Messages, `Html.component` and its `update`, and named `Command.Service` and `Command.make` definitions. Remote state lives in the Model. The view never handles transport, retries, or process startup.

One send follows one path: feature → Message → `update` → named Command → `RpcClient` over the shared contracts' `toRpcGroup` → server capability. The server stays authoritative; a cartridge owns any durable behavior. The Command returns a result Message, and `update` folds it into the Model.

Render the same component on the server and in the browser. `apps/web/src/server/docs-effect-ui.ts` renders the HTML and encodes the state handoff. The browser entry adopts it, provides the RPC Layer, then reads the URL. Test transitions with `Story`, drive the view with `HtmlScene`, and check hydration in a real browser.

## Wiki writing

Write new Brain pages as `.mdfx`. Follow [write-a-wiki-page](/skills/write-a-wiki-page) for prose, visuals, code excerpts, and content-build diagnostics.

## Nouns

- **Contract**:
  - Home: `packages/core/src/contracts.ts`
  - Runtime job: Shared name, schemas, failure, annotations, and approval setting.
- **Capability**:
  - Home: `packages/core/src/inspect-file.ts` or `apps/site/src/capabilities/<name>.ts`
  - Runtime job: Binds one contract to its server-side handler with `implement`.
- **Projection**:
  - Home: `packages/capability/src/to-<surface>.ts`
  - Runtime job: Expose implemented capabilities on one runtime surface.
- **Cartridge**:
  - Home: `packages/<name>/src/`
  - Runtime job: One Layer with its own infrastructure; it must pass the cartridge test in `VISION.md`.
- **Machine**:
  - Home: `packages/core/src/<name>-machine.ts`
  - Runtime job: Own one finite domain lifecycle.
- **Feature**:
  - Home: `apps/web/src/features/<name>/`
  - Runtime job: Thin route and view that read the Model and send Messages.
- **System page**:
  - Home: `.brain/areas/<name>.mdfx` (legacy `.svx` is readable)
  - Runtime job: Public page at `/systems/<name>` for one system rat-stack ships: what it does, the standard it keeps, and how to check it. The content build rejects a system page without those three sections or outside `.brain/areas/`.
- **Client**:
  - Home: `apps/web/src/client/<name>/`
  - Runtime job: Own the Effect UI component's Model, Messages, update, and named Commands; Commands call an `RpcClient` over the contract group.

## Packages

Every `apps/*` and `packages/*` workspace has one entry here. Add, rename, or delete the entry in the same change as the workspace.

- **`@rat-stack/catalog`**:
  - Path: `packages/catalog`
  - Role: Private monitoring Domain model. `Item` owns observations and Keep/Drop decisions per canonical URL. Its event log is authoritative; `ItemHistory` is a rebuildable summary with cursor-paged event history. `CatalogIndex` writes replay-idempotent `stream:seq` rows through `CatalogStore`; native `Rising`, `RepeatAuthors` and `Suggestions` Queries read that derived index with bounded windows and keyset pages. `RecordSuggestion` queues an outside suggestion as a sighting from source `suggestion:<kind>`; nothing is published until the desk keeps it and opens a content PR. `Feedback` owns private agent reports from `send_feedback`, keyed by a digest of the report: identical reports merge, `ResolveFeedback` and `DismissFeedback` close one with a reason, a later identical report reopens it, and the `FeedbackInbox` Query pages them by status. The memory store runs in stories. The domain package imports only `@alchemy.run/domain` and `effect`; tests also use the test harness.
- **`@rat-stack/catalog-server`**:
  - Path: `apps/catalog`
  - Role: Private Catalog cartridge. Owns `CatalogWorker`, Domain Durable Objects, D1 migrations and index, operator bearer-token middleware, and the suggestion queue and anonymous feedback adapters. Only `apps/site/src/catalog.ts` imports the integration. The main Stack calls `catalogStack` through that seam to bind `CATALOG` and the redacted `CATALOG_OPERATOR_TOKEN` to Mischief. Missing or empty credentials deny access. No catalog contents reach public pages. See `apps/catalog/README.md` for smoke checks, the package-independent fallback and production retention.
- **`@rat-stack/memes`**:
  - Path: `packages/memes`
  - Role: Meme template Domain model. One bounded `TemplateCatalog` event log owns caption lore, provenance, rights, exposure, takedowns, and image references. `MemesReadApi` lists, searches, and gets templates; `MemesOperatorApi` saves lore and images and removes images behind the `MemeOperatorToken` and `ImageVerifier` ports.
- **`@rat-stack/memes-server`**:
  - Path: `apps/memes`
  - Role: Public, unlisted template catalog at `memes.ratstack.sh`. `MemesWorker` serves HTML, Markdown, `/llms.txt`, read-only MCP, and token-gated images; `MemeImages` is the R2 bucket. `apps/infra/alchemy.run.ts` yields both directly. Every response is `noindex`. A saved image needs a rights record, and a public one needs cleared rights. See `apps/memes/README.md` for lore seeding, takedown, and recovery.
- **`@rat-stack/standards`**:
  - Path: `packages/standards`
  - Role: Pure `@alchemy.run/domain` + `effect` fleet standards parity and chaos-recovery RTO model. `RepoStandard` tracks repository pin drifts, expired or unregistered limits, stale open PRs, and orphaned worktrees with `AcknowledgeDrift`, `CharterMigration`, and `ResolveDrift` decisions. `ChaosDrill` tracks Rung 1-3 recovery-time drills (`replay-d1`, `host-failover`, `scheduled-chaos`) and alarms on any lost event or RTO budget regression. Imports only `@alchemy.run/domain` and `effect`.
- **`@rat-stack/vendor-watch`**:
  - Path: `packages/vendor-watch`
  - Role: Pure `@alchemy.run/domain` + `effect` external vendor surface watch model. `VendorSurface` snapshots OpenAPI, MCP, docs, and `llms.txt` surfaces, emits zero events on unchanged digests, computes structured `added`/`removed`/`modified` diffs on change, and records `keep`/`snooze`/`route-to-desk` triage decisions through `VendorChanges`. Imports only `@alchemy.run/domain` and `effect`.
- **`@rat-stack/steward-server`**:
  - Path: `apps/steward`
  - Role: Portable Cloudflare and `celld` Worker cartridge composing `@rat-stack/standards` and `@rat-stack/vendor-watch` into `StewardWorker` with Domain Durable Objects, replayable `StewardIndexDatabase` (SQLite/D1 with divergent-replay triggers), fail-closed `STEWARD_OPERATOR_TOKEN` middleware, `GET /healthz`, Rung 2 live failover drill runner (`runLiveStewardDrill`), and Rung 3 scheduled Cron Trigger (`0 */6 * * *`). Not mounted on `apps/site`. See `apps/steward/README.md` and `.brain/areas/steward.mdfx`.

- **`@rat-stack/capability`**:
  - Path: `packages/capability`
  - Role: `defineContract`, `implement`, and the `toCommand`, `toHttpApi`, `toToolkit`, `toRpc`, `toCodeMode`, and browser-safe `toWebMcp` projections. `caller-surfaces` filters MCP and Code Mode by authenticated caller. Also owns authorization, approval, the authority and verdict vectors, `./conformance`, and their Lean proofs
- **`@rat-stack/agent-front-door`**:
  - Path: `packages/agent-front-door`
  - Role: Hosted HTTP/OpenAPI, MCP, A2A and discovery routes, Web Bot Auth directory, `LegacyMcp`, three agent rate limits and optional DNS-AID on the existing zone. Only `apps/site/src/agent-front-door.ts` imports it. The site supplies contracts, auth, content and sandbox services and keeps the shared interest limit. The Swag server owns its global submission limit. Workshop shares session primitives through capability. See the package README for removal and retention.
- **`@rat-stack/code-mode`**:
  - Path: `packages/code-mode`
  - Role: Code Mode host and sandbox adapters. The Cloudflare entry declares `CODE_SANDBOX` and loads a fresh isolated Worker per run. Only `apps/site/src/code-mode.ts` imports the cartridge. The Node entry exposes the subprocess layer. Capability owns the shared projection, service identity and proof-backed policy. See `packages/code-mode/README.md` for the disabled seam and removal steps.
- **`@rat-stack/core`**:
  - Path: `packages/core`
  - Role: Shared contracts and the job-shaped ports that cartridges implement, including intake (`IntakeAdapter`), flags, feedback, suggestions, swag, learning, and `workshop-content` schemas. Owns the `inspectFile` handler, lifecycle machine, and `FileInspector`, the join protocol specs, and the `events-off`, `crash-off`, `intake-off`, and `observability-off` seams. Provider adapters stay out
- **`@rat-stack/spec`**:
  - Path: `packages/spec`
  - Role: Dev-only protocol checks and deterministic Effect replay. `spockLayer` runs Spock 0.18.0 in scoped child processes. Use `spock check` on `.spock` models, `spock prove` with Z3 for induction and `spock trace` for observations from local `workerd` Durable Objects. Keep the checker out of Worker imports.
- **`@rat-stack/check-harness`**:
  - Path: `packages/check-harness`
  - Role: Verdict schema and `runCheck` for operational checks. A crash or an undecodable result becomes a `hold`, never a pass. `gateOutcome` needs a passing exit code and a nonzero control count, and `bindToRequest` refuses evidence from another request. `packages/deploy` uses it for deploy checks and `@rat-stack/judge-router/check` uses it for judge evals. An eval verdict sets `evaluationOnly`, so it can never authorize a deploy.
- **`@rat-stack/deploy`**:
  - Path: `packages/deploy`
  - Role: Deployment driver behind the root `deploy:plan`, `deploy:prod`, `deploy:rollback`, and `state:copy` scripts. `deployPlan`, `deployProd`, `deployRollback`, and `stateCopy` are capabilities. An XState machine classifies the Alchemy plan, asks for approval, applies it, checks live behavior, and saves receipts. A post-deploy watch can roll back Workers. Follow `skills/ship`.
- **`@rat-stack/database`**:
  - Path: `packages/database`
  - Role: Database cartridge: the `RunLog` service and the `DatabaseVendor` choice (D1 or Hyperdrive Postgres), with each vendor's schema, migrations, and resources
- **`@rat-stack/auth`**:
  - Path: `packages/auth`
  - Role: Better Auth cartridge over the chosen `DatabaseVendor`: `Auth`, `CurrentPerson`, and the RPC middleware that provides it; only `Unauthenticated` crosses the wire. `@rat-stack/auth/devtools` adds `runAsPerson`, the dev-only `rat_test_person` capability, and `testPersonLayer`
- **`@rat-stack/flags`**:
  - Path: `packages/flags`
  - Role: Typed flags cartridge: scoped evidence ladders, Config and memory adapters, cartridge-owned Alchemy KV, and a default Durable Object ledger. The DO commits values, receipts, and projection markers together; alarms project to KV. Readers never call the DO. Empty KV uses Config or declared defaults; read failures follow the catalog's `failurePolicy`. `EVENTS_ENABLED` stays deploy-time Config. Core owns declarations and the `flip_feature_flag`, `record_flag_evidence`, and `read_flag_ledger` contracts. Climbs use capability approval; `off` bypasses approval but stays audited. Only the CLI mounts operator capabilities; its default composition has no live ledger. Public readers and the sandbox stay read-only. Follow `packages/flags/README.md` to replace both readers with declared defaults and remove the adapter and its runtime tests.
- **`@rat-stack/events`**:
  - Path: `packages/events`
  - Role: Events cartridge: capture-first request analytics. `withEventCapture` records one `request` event per HTTP request into core's `EventSink` port and owns visitor ids, the visitor salt, identity modes, and query and geography redaction. `src/basin.ts` provides the Basin-backed sink and salt; `src/memory.ts` is the in-memory sink for tests. `@rat-stack/events/site` is the one seam: `apps/site/src/events.ts` is the only file outside the package that imports it, and `rat-stack-boundaries/no-cross-layer-imports` enforces that. Follow `packages/events/README.md` for the fallback, package deletion, lint budget, retention inventory and spec citations. Core owns the `EventSink` port (no-op default), the `RawEvent` wire schemas, `@rat-stack/core/events-off`. Tests are property and model based (`it.prop`, `it.effect.prop`). `EVENTS_ENABLED` (default false) turns capture and the catalog, sink, and pipeline on, and reads `EVENTS_SINK_TOKEN` at deploy time only; off still declares the bucket, stream, and salt so their state survives. `EVENTS_IDENTITY_MODE` picks `daily` or `persistent` visitor ids
- **`@rat-stack/basin`**:
  - Path: `packages/basin`
  - Role: Shared Alchemy declarations for retained R2, Pipelines, and Iceberg storage: `basinStream` and `icebergSink`. Callers supply names, tables, and maintenance settings. Events and intake both import it; it holds no event schemas or intake behavior.
- **`@rat-stack/tunnel`**:
  - Path: `packages/tunnel`
  - Role: Cloudflare Tunnel cartridge for one loopback origin. `tunnelDomain` declares token-free tunnel state, ordered ingress, a host-only cache bypass, and proxied DNS. Callers supply the resource ID and provide `tunnelProviders` alongside the Cloudflare providers. Rat-stack's Stack does not include it. The package README covers connector custody, scoped planning, and removal.
- **`@rat-stack/private-wiki`**:
  - Path: `packages/private-wiki`
  - Role: Private structured corpus wiki cartridge for SKOS taxonomies, atomic claims, and source-cited LLM wikis. Decodes `data/*.jsonl`, `taxonomy/concepts.json`, `scripts/aliases.json`, `llms.txt`, and markdown bodies at the boundary, serves HTML/JSON/Markdown/search/graph/taxonomy/`/healthz` with `noindex, nofollow` and `private` headers, provides a composable `AccessGate` (`?k=` share-key bootstrap into an `HttpOnly; Secure; SameSite=Lax` HMAC-SHA256 cookie, passphrase login/logout, optional Bearer, or `AccessGate.open` for tailnet loopback), and projects read-only bounded `privateWikiCodeMode` capabilities through `@rat-stack/capability` with a surface fence (`["cli", "code-mode", "session"]`) that refuses public/external MCP and HTTP API surfaces. `@rat-stack/private-wiki/node` owns the Effect `FileSystem` loader and static prerenderer; `@rat-stack/private-wiki/off` provides the disabled seam. Rat-stack's public site does not mount it; downstream private corpora wire it in one line against their own private data. All tests use synthetic fixtures.
- **`@rat-stack/wiki`**:
  - Path: `packages/wiki`
  - Role: Domain model for a revisioned public wiki. `ValidateBatch`, `CommitBatch`, and `RollbackToRevision` check the whole candidate through Lore's wiki compiler and refuse private paths, hosts, and secret shapes. `WikiPublicApi` is read-only; `WikiOperatorApi` needs the operator token. In-memory index only. No Worker mounts it.
- **`@rat-stack/voice`**:
  - Path: `packages/voice`
  - Role: Private, call-scoped XState machine for verified recall and authorized playout. The host supplies trust, memory, media and avatar ports. The Node entry `./livekit` binds LiveKit audio and streaming speech to the reply gate. Verified calls send Lip Kit 4 cues for released replies. Only an authorized session can run the offline diagnostics. `./off` disables the call entry. No site, CLI or public MCP mount.
- **`@rat-stack/iphone`**:
  - Path: `packages/iphone`
  - Role: Private phone cartridge. `iphoneReadSurfaces` projects three reads; `iphoneSurfaces` adds guarded acts and one composed location read. Both are caller MCP and Code Mode only, for authenticated `shitrat-session` principals. The host supplies the `IphoneDriver`, session, and audit ports. `./conformance` runs the versioned adapter vectors against synthetic fixtures. Not mounted on the site or CLI.
- **`@rat-stack/box-modeling`**:
  - Path: `packages/box-modeling`
  - Role: Host cartridge that lets an agent box-model over flat reference pictures in small, typed, undoable moves. `ModelEngine` is a pure port, mesh and move in, mesh out; `BenchFiles` keeps pictures and models. `./baku` runs the host's own Baku as a child process and is the only module that knows it. Several agents can share one model through a Domain aggregate, `SharedModel`, in one local SQLite file: versions, claimed regions, two-sided seams, per-agent undo and requests, plus morphs that are marked when the mesh under them changes. `Messenger` is the port for telling another agent; the host supplies the command. `spec/CommitRule.spock` models the commit rule. Projects to MCP and Code Mode over stdio, ships no listener, and exposes no raw-code tool. Not mounted on the site or CLI.
- **`@rat-stack/genai-cost`**:
  - Path: `packages/genai-cost`
  - Role: `gen_ai_cost` prices Anthropic Messages, OpenAI Responses and Chat Completions usage or a v0.1.0 inference span at caller-supplied dated rates, including long prompts and cache writes. `gen_ai_trace_cost` reconciles whole traces and counts each completion once; both unmounted capabilities return exact picounits or a named refusal.
- **`@rat-stack/x`**:
  - Path: `packages/x`
  - Role: Seven read-only X lookups through caller MCP and Code Mode. The host supplies the reader, search, session, and audit ports; the cartridge makes no network calls and holds no credentials. `xPacingLayer` is optional. Write ports are declared, but no capability exposes them. Not mounted on the site or CLI.
- **`@rat-stack/loops`**:
  - Path: `packages/loops`
  - Role: Private Domain model that decides what an event does to an open loop. `EventDecision` records the first decision per event and mode; `LoopRunner` classifies through the `LoopClassifier` port, `replayPage` reads history from `EventSource`, and `shadow` mode never changes loops. `LoopsApi` exposes import and history to operators. Tests use synthetic data. Not mounted.
- **`@rat-stack/mailwatch`**:
  - Path: `packages/mailwatch`
  - Role: Host cartridge that reports new inbound mail from watched senders to a named desk, with an optional unanswered-reply backstop. The host supplies `MailboxSources` and `Delivery` and runs `tick` on a timer. Delivery is at least once; dedupe by `fireId`. `./sqlite` persists Domain state, `./off` keeps the tick command, and Spock and Lean models check it. No site binding.
- **`@rat-stack/mailwatch-gmail-mirror`**:
  - Path: `packages/mailwatch-gmail-mirror`
  - Role: Read-only `MailboxSources` adapter over a local Gmail mirror, one SQLite index per account. The host passes the root and account list. It opens each index read-only and never calls Gmail.
- **`@rat-stack/decision`**:
  - Path: `packages/decision`
  - Role: One decision card, from a person's choice to a receipt, with undo, safe retry and answers that arrive from elsewhere. The host supplies the `DecisionTransport` and `DecisionStore` ports and owns every record; the cartridge stores nothing. `./machine` owns the lifecycle, `./ui` is the Effect UI card, and `./off` has the disabled ports and a plain-text prompt. `decision_read` reaches every surface. `decision_submit` and `decision_undo` allow only `session`, `http` and `rpc`, and the host's `Authorize` policy must refuse agent credentials there. `spec/Decision.spock` models one card, a second surface and the owner; `./conformance` runs the versioned vectors. Not mounted.
- **`@rat-stack/broadcast-drafts`**:
  - Path: `packages/broadcast-drafts`
  - Role: Domain model for immutable mail drafts. ReadApi and AgentApi have no approval commands. Only channel-listed people use ApprovalApi. AppApi records checks and claims due handovers. The host supplies storage, clock, identities, approval delivery, destination, checks and sender. Run `./conformance` against two connections. Not mounted.
- **`@rat-stack/decision-domain`**:
  - Path: `packages/decision-domain`
  - Role: Domain model for a person's decision inbox. A desk proposes a card, Switchboard opens and triages it, and only the signed-in person answers. `src/authority.ts` is the one table of who may do what. An answer is checked against the content the person saw, and work can't start until the undo window closes. The host supplies `RequireDecisionActor`, an `InboxStore` and a `WakeDelivery` adapter. Its four Apis are `PersonApi`, `SwitchboardApi`, `DeskApi` and `SideChatApi`. `spec/DecisionDomain.spock` models one guarded card, and `./conformance` runs the versioned vectors. `@rat-stack/decision` draws one card; this package owns the records.
- **`@rat-stack/burner-mail`**:
  - Path: `packages/burner-mail`
  - Role: Receive-only test inbox contracts, CLI, fleet MCP, client and memory store. Keep out of public, browser and site surfaces.
- **`@rat-stack/burner-mail-server`**:
  - Path: `apps/burner-mail`
  - Role: Private BurnerMailStack with its own state store. The approved exception to Domain uses SQLite Durable Objects so deletion and expiry can drop mail without retaining a Domain event log. Keep the email failure fence around the entire handler because Alchemy includes recipients in failure logs.
- **`@rat-stack/decision-server`**:
  - Path: `apps/decision`
  - Role: Private Worker that hosts `@rat-stack/decision-domain`. `DecisionStack` in `apps/decision/alchemy.run.ts` is a separate Stack with its own state store, so the site's deploy never touches it. It owns sign-in for each caller, the D1 inbox index, the live `InboxHub`, the per-minute deadline sweep and signed wake requests. The site and `apps/infra` never import it. See `apps/decision/README.md` for routes, credential rotation and removal.
- **`@rat-stack/judge-router`**:
  - Path: `packages/judge-router`
  - Role: Reusable rules-first bounded decision routing cartridge with a redacted shadow judge, atomic admission ledger, and promotion scorecards. Pure application code computes the legal action menu and runs the deterministic `v0` baseline first; singleton menus short-circuit with zero model calls. Enforces a strict `onExcessProperty: "error"` `JudgeState` fence and `<32K` token ceiling before invoking any `Judge` adapter, averages `choice` options in canonical and reversed order (`canonical-reverse-mean-v1`), and atomically claims `(sourceRevision, contextRevision, questionSetVersion, model)` before paid calls with per-pass caps and zero automatic retries on `pending` or HTTP `429`. `model` is the pinned judge model, so changing the pin gives every case a new identity. The ledger stores the judge's full answer; a repeated identity replays it under the current confidence policy with no paid call. `@rat-stack/judge-router/typesafe` provides the pinned TypeSafe adapter (`jev-1.13.0`, refusing moving aliases and response model drift); `@rat-stack/judge-router/node` provides the built-in `node:sqlite` WAL admission ledger and `0600` JSONL receipt sink; `@rat-stack/judge-router/eval` provides separated `synthetic`/`explicit`/`inferred` cohort scorecards, exact 95% Clopper–Pearson intervals, Wilson lower bounds, planted-bug mutation checks, and promotion verdicts over `@rat-stack/capability/conformance`; `@rat-stack/judge-router/check` turns one eval run into a `@rat-stack/check-harness` verdict that passes only with full coverage and every planted bug caught, and `pnpm eval:replay` runs it offline on recorded synthetic answers; `@rat-stack/judge-router/off` provides the rules-only disabled seam. `spec/JudgeAdmission.spock` model-checks the admission and non-interference invariants. All tests use synthetic fixtures.
- **`@rat-stack/workload-identity`**:
  - Path: `packages/workload-identity`
  - Role: Library that checks who is calling from a signed OIDC token and an exact list of grants. `GithubIdentity` and `VercelIdentity` accept only `RS256`; `SupabaseIdentity` takes one configured public-key algorithm per project. A GitHub job from a reusable workflow needs its own `jobWorkflowRef` in the grant, and Supabase needs a list of apps in `clientIds`. Clocks may differ by 5 seconds. `authorizeGithub`, `authorizeVercel` and `authorizeSupabase` are pure. `IdentityRefused` means 401 at the `token` stage and 403 at the `grant` stage; `IssuerKeysUnavailable` means 503. Errors and spans carry only fixed words. Never add wildcards, a shared-secret algorithm or a token value to them. It keeps no replay state, so the caller caps repeated use. No capability or app mounts it. Read `packages/workload-identity/README.md` before you grant a caller.
- **`@rat-stack/tarpit`**:
  - Path: `packages/tarpit`
  - Role: Bounded decoys for scanners and AI agents that probe for leaked secrets, with traceable canaries and a hit ledger. It answers only listed decoy paths; every other request reaches the host unchanged. The core imports only `effect`. `./cloudflare` declares the HMAC key, D1 ledger and daily purge cron on the host's Stack, and a host route that clashes with a decoy fails the mount. `./vercel` provides rewrites and a handler. Hits store a pseudonymous address hash, never the address, headers or body. `./off` returns the host's app, and `./conformance` runs the versioned vectors. Only `apps/site/src/tarpit.ts` imports it. That seam mounts the `observe` stage outside every other wrapper on Mischief, so a probe gets an empty 404 and one ledger row. It lists every route the site serves, and `apps/site/test/tarpit.test.ts` fails when one is missing. See `packages/tarpit/README.md` for stages, limits and deletion.
- **`@rat-stack/turbo-cache`**:
  - Path: `packages/turbo-cache`
  - Role: Thin project declaration of `alchemy-turbo-cache` `0.1.0`, pinned to Git commit `1350143b26b880513dfdae9a7f09e22b836dca04`. The external package owns the binary-protocol Worker, lifecycle-expiring R2 bucket, team-scoped writer and opt-in reader credentials and read-only state-to-stdin handoff. Its Git `prepare` builds exports during installation, authorized by the package-specific `allowBuilds` entry. Rat-stack supplies prefix `TurboCache`, team and reader `rat-stack`, seven-day retention and prod-only resource retention. The Stack includes it with `yield* turboCache`. The local seam test preserves the exact four resource FQNs and both credential handoffs, including reader PUT refusal; the README records trust limits and removal steps.
- **`@rat-stack/observability`**:
  - Path: `packages/observability`
  - Role: Private native tracing, Worker telemetry and sampling, request logs and redacted incidents. Only `apps/site/src/observability.ts` and `apps/web/src/observability.ts` import the cartridge. Both can switch to `@rat-stack/core/observability-off`. HTTP privacy stays in the site and applies independently. Crash archiving stays in `@rat-stack/crash`. See `packages/observability/README.md` for removal.
- **`@rat-stack/workshop`**:
  - Path: `packages/workshop`
  - Role: Isolated Tokenmaxx attendee directory and setup help. The `Workshop` Worker binds `WorkshopLegacyMcp` and `WorkshopHelpDesk`. Operator tools are HTTP-only. Only `apps/site/src/workshop.ts` imports this package. The Stack yields its default export. Public pages, signup and inbound forwarding remain independent. See `packages/workshop/README.md` for removal and state retention.
- **`@rat-stack/crash`**:
  - Path: `packages/crash`
  - Role: Private crash-trace archive: trace schemas, `captureCrashes`, and the R2 archive layer (`@rat-stack/crash/r2`). The package owns `MischiefCrashTail`, its listener and `MischiefCrashBucket` (retained in prod). Only `apps/site/src/crash.ts` imports the cartridge. Re-export from `@rat-stack/core/crash-off` there to remove it. See `packages/crash/README.md`
- **`@rat-stack/interest`**:
  - Path: `packages/interest`
  - Role: Signup, confirmation, application delivery and retention on Mischief. The cartridge binds the existing Interest and InterestIndex Durable Objects and schedules the five-minute reconciliation sweep. Only `apps/site/src/interest.ts` imports it. The site supplies page rendering and the shared IP limiter and keeps unsubscribe forwarding. See `packages/interest/README.md` before removing any bindings.
- **`@rat-stack/intake-live`**:
  - Path: `packages/intake-live`
  - Role: Live adapters for core's intake ports (`IntakeAdapter`): signed single-use tickets, contact answers sealed with a per-contact key, erasure, abuse scoring through Judge Router, and an optional Basin mirror in `./basin`. Only `apps/site/src/intake-live.ts` imports it (re-exporting `@rat-stack/core/intake-off` removes it). `packages/interest` takes the adapter as a parameter, and `apps/site/src/site-tickets.ts` uses it for suggestions and swag when Interest is removed.
- **`@rat-stack/swag`**:
  - Path: `packages/swag`
  - Role: Swag Domain model, Shelf inventory and shipment history, contact and evidence schemas, vault migrations and Lean inventory proofs. The operator scripts and specification checks use this library independently of the server.
- **`@rat-stack/swag-server`**:
  - Path: `apps/swag`
  - Role: SwagWorker, the D1 vault connection and the public intake adapters. Only `apps/site/src/swag.ts` imports the server. The main Stack calls `swagStack(mischief)` through that seam. The site keeps page copy, citation lookup, privacy and `INTEREST_PER_IP` (1004). The cartridge owns `SWAG_SUBMIT_GLOBAL` (1005). See `apps/swag/README.md` before disconnecting the retained Worker, Shelf or vault.
- **`@rat-stack/subscriber-delivery`**:
  - Path: `packages/subscriber-delivery`
  - Role: External subscriber intake and confirmation adapter; implements core's job-shaped `SubscriberIntake` and `SubscriberConfirm` ports, provided by the Worker, never imported by core
- **`@rat-stack/learn`**:
  - Path: `packages/learn`
  - Role: Source-derived public concept deck and the learning lifecycle. Stateless capabilities return compact progress; `@rat-stack/learn/local` owns the local JSONL adapter and capabilities. The CLI provides the filesystem platform for core's `LearnerProgress` port.
- **`@rat-stack/learn-feedback`**:
  - Path: `packages/learn-feedback`
  - Role: Learner device approval and authenticated card feedback. Only `apps/site/src/learn-feedback.ts` imports the cartridge. The main Stack provides its private `LearnFeedbackAuth` Worker through that seam. With `AUTH_ENABLED` off, the foundation still declares `LearnFeedback-d1` and `LearnFeedbackSecret`. Anonymous `send_feedback` stays with Catalog. See `packages/learn-feedback/README.md` for removal and retention.
- **`@rat-stack/code-snippets`**:
  - Path: `packages/code-snippets`
  - Role: Build-only pipeline for source-checked code excerpts: fence parsing, pinned commits and ranges, drift diagnostics, and highlighting. `./git`, `./shiki`, and `./plain` are adapters; `./fetch` backs `pnpm sources:fetch`. `apps/site/scripts` uses it. No Worker imports it.
- **`@rat-stack/og`**:
  - Path: `packages/og`
  - Role: Build-only social cards. Renders 1200×630 PNGs with bundled fonts and emoji. The site export and Website prerender builds check cards and HTML metadata against their published routes. Workers serve generated assets and never import the package.
- **`@rat-stack/motion`**:
  - Path: `packages/motion`
  - Role: Easing, tweens, fixed-step springs and interpolation in dependency-free TypeScript. `@rat-stack/motion/effect-ui` adds Model schemas, messages, `advance`, frame scheduling and reduced-motion handling. Effect UI and Effect are optional peers.
- **`@rat-stack/lore`**:
  - Path: `packages/lore`
  - Role: Public content graph and traversal service. `./wiki-compiler` checks links, budgets, and glossary use for the content build and `@rat-stack/wiki`
- **`@rat-stack/devtools`**:
  - Path: `packages/devtools`
  - Role: 🐀 devtools cartridge: `CallLog`, `record`, and the `rat_*` capabilities that list, read, dispatch, replay, and diff capability calls
- **`@rat-stack/warm-check`**:
  - Path: `packages/warm-check`
  - Role: Development-only type checks and pinned declaration lookups from one warm patched `tsc` per checkout. The read-only tools `check_types`, `find_symbol`, `read_symbol` and `warm_status` appear only with the CLI's `--devtools`. A warm answer needs a passing canary and source text that matches disk; otherwise the check runs cold. A check that cannot finish fails instead of returning an empty list. Only `apps/cli/src/warm-check.ts` imports it, and it must never reach a deployed bundle. `pnpm check` is still the gate.
- **`@rat-stack/web`**:
  - Path: `apps/web`
  - Role: Effect UI on Vite, deployed as `Website` through `Cloudflare.Website.Vite` (`apps/web/src/website.ts`). Vite builds browser entries and the asset manifest, then builds the Worker `fetch` function and prerenders `prerenderPaths` through it. Cross-page links load a fresh document with its own hydration props and state. See `.brain/areas/web.mdfx`. Commands at `/search` use an Effect `RpcClient` over `toRpcGroup`. `src/server/website-bindings.ts` forwards `/rpc` to the private `RpcBackend`. In dev, `#backend` serves `/rpc` in process and exposes `/__rat/rpc` for the overlay and `/__rat/mcp` for `rat_*` tools. The production bundle test verifies that dev modules and test people stay out. Include the resource in the Stack with `const website = yield* Website;`.
- **`@rat-stack/cli`**:
  - Path: `apps/cli`
  - Role: Composition root: one command per capability (`inspectFile` is also `stats`), plus `catalog`, `openapi`, `serve [--devtools]`, `mcp [--code-mode] [--devtools]`, `intake`, and `verify`. Also builds the published `ratstack` npm package: `src/ratstack.ts` bundles the local learn commands and a learn-only `mcp` into `dist/npm` with Vite. `test/ratstack.e2e.test.ts` proves the package holds no devtools and serves only the learn tools
- **`@rat-stack/infra`**:
  - Path: `apps/infra`
  - Role: Alchemy Stack: the project's cloud footprint as one Effect program
- **`@rat-stack/site`**:
  - Path: `apps/site`
  - Role: Cloudflare Worker: the public site, agent discovery, and sandboxed execute surface
  - Startup report: `scripts/startup-report.ts` measures Alchemy's actual upload for each Worker. It follows static imports from each entry, counts shared chunks once and excludes dynamic-only chunks. It logs entry, static startup and total upload bytes, the change since the last run, and the share of Cloudflare's real limit (64 MiB uncompressed per Worker; startup must finish within 1 second). Size never fails the build. It warns past half of Cloudflare's limit. The behaviour checks still fail: no auth code in the public Worker, no build-only modules, Workshop isolation, and lazy learning code. Growing page data stays in static assets outside the startup code. Measurement and profiling: `apps/site/STARTUP.md`.
