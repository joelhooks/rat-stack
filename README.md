# rat-stack 🐀

_An Effect stack so pure (aspirational) Kit Langton will blush._

[![CI](https://github.com/joelhooks/rat-stack/actions/workflows/ci.yml/badge.svg)](https://github.com/joelhooks/rat-stack/actions/workflows/ci.yml)

Build an Effect app and its cloud as one typed program. Joel's goal is the best Effect + Alchemy application we can build; `VISION.md` explains why. `AGENTS.md` sets exact pins, checks, and hooks. The public tree lets you steal ideas. It carries no product support promise.

The **pnpm + Turborepo workspace** includes a working Effect v4 CLI, tests, formatting, and type-aware linting. Vendored source mirrors cover Effect, effect-solutions, XState, and Alchemy.

Define a **Contract** with Effect input, output, and failure schemas plus annotations. Bind a server-side handler, then project the capability onto every agent surface. The same `inspectFile` capability is the `stats` command, `POST /inspectFile` with an OpenAPI document, and an MCP tool over stdio.

## Specification, proofs, and conformance

Start with the [specification guide](https://ratstack.sh/systems/specification). [SPEC.md](https://github.com/joelhooks/rat-stack/blob/main/SPEC.md) gives a failure case for each of [seven conditional laws](https://github.com/joelhooks/rat-stack/blob/main/SPEC.md#3-conditional-conformance-laws-v01). [Epistemic telemetry](https://ratstack.sh/lore/epistemic-telemetry) explains how to read the evidence.

- Lean 4.37.0 checks 26 theorems across [Shelf inventory](https://github.com/joelhooks/rat-stack/tree/main/packages/swag/formal) and the [Authority Policy and Verdict Lattice](https://github.com/joelhooks/rat-stack/tree/main/packages/capability/formal).
- The 970 portable vectors include [858 authority cases](https://ratstack.sh/vectors/authority-boundary.v1.json) and [112 verdict and gate cases](https://ratstack.sh/vectors/verdict-lattice.v1.json). Import them from `ratstack/vectors/`. The checks in `ratstack/conformance` have no runtime dependencies.
- Use `verifyAuthorityVectors` and `verifyVerdictVectors` to compare your implementation with the reference answers. For your own policy, pass your cases and evaluator to `verifyAuthorityProfile`. The Lean proofs cover the reference models only.
- A `retired` gate leaves active verdicts unchanged. Retired gates alone cannot grant permission. Use `assessEvidenceCompleteness` to see when a failure rests on partial evidence.
- [`@rat-stack/spec`](https://github.com/joelhooks/rat-stack/tree/main/packages/spec) runs Spock 0.18.0 on ten protocol specs and replays failing traces in Effect. Seven are in core; the others cover Decision, Judge Router admission and Mailwatch. Z3 proves delivery safety for any positive attempt limit under the model’s assumptions. `spock trace` checks observations from local `workerd` Durable Objects. Try [revocation during approval](https://github.com/joelhooks/rat-stack/blob/main/packages/core/spec/AuthorityBoundary.md#approval-wait), [delivery after a lost reply](https://github.com/joelhooks/rat-stack/blob/main/packages/core/spec/DeliveryReplay.md) or [SharedAlarm](https://github.com/joelhooks/rat-stack/blob/main/packages/core/spec/SharedAlarm.md). A dead letter records `remoteEffect` as `applied`, `not-applied` or `unknown`. One shared alarm tracks the earliest active deadline.

The [JSON report](https://ratstack.sh/spec/telemetry.json) lists evidence tiers and counts theorems and vectors. For each law, `declaresNotChecked` indicates whether the ledger marks any claim as unchecked. See the [conformance ledger in SPEC.md](https://github.com/joelhooks/rat-stack/blob/main/SPEC.md#5-reference-implementation-conformance-ledger) for individual unchecked claims and the checks cited for each law.

Run `pnpm spec:telemetry` to rebuild it locally. Use `--out report.json` to save the same JSON. Run each cited check for fresh results.

## Use it as a reference

rat-stack works best as a reference: read it, run it, and take the patterns you need into your own project. Copying the whole thing is the exception. A copy inherits every pin, fence, and cartridge, and you own each upgrade after that.

Clone it, then install and verify it:

```sh
gh repo clone joelhooks/rat-stack
cd rat-stack
nvm use
pnpm install
pnpm vendor:agent-sources
pnpm sources:fetch
pnpm turbo run check test build
```

Node `24.22.3` and pnpm `11.29.0` are the supported versions. `packageManager` pins pnpm `11.29.0` exactly, so Corepack installs that version. `.nvmrc` names Node `24.22.3` for nvm and fnm, and `engines` sets minimums. `devEngines` names the same versions but only warns, so a different tool still installs. Keep exact package-manager pins with `onFail: "error"` out of anything another tool installs as a package: it fails every consumer whose npm or pnpm differs.

## Try the example web feature

Open `/search` with `pnpm dev`. The document browser in `apps/web/src/client/docs/` is the Effect UI blueprint. Its HTML view sends Messages to a schema-backed component. The component runs named Commands that call the shared `search` and `read` contracts through an Effect `RpcClient`; their results become Messages back to the Model. The server renders the initial view and ships a state handoff so the browser can adopt it before making RPC calls. See [Web feature blueprint](AGENTS.md#web-feature-blueprint).

## Workspace layout

There are 10 apps and 47 packages. Each is named `@rat-stack/<directory>`, except the six server apps: `burner-mail-server`, `catalog-server`, `decision-server`, `memes-server`, `steward-server`, and `swag-server`. [AGENTS.md](AGENTS.md#packages) describes each workspace's exports, seams, and rules.

### Apps

- **`apps/burner-mail`** runs its own private Stack and SQLite Durable Objects.
- **`apps/cli`**: composition root for the local CLI, HTTP API, and MCP server, and for the published `ratstack` package
- **`apps/infra`**: the Alchemy Stack, Cloudflare by default, plus the preview Stack
- **`apps/site`**: the public site Worker: content, agent discovery, and sandboxed execute
- **`apps/web`**: the Effect UI reader and `/search`, deployed as `Website`
- **`apps/catalog`**: private Catalog Worker for monitoring, suggestions, and agent feedback
- **`apps/memes`**: unlisted meme template catalog Worker and its image bucket
- **`apps/steward`**: portable Worker for fleet standards, vendor watch, and recovery drills; the Stack does not deploy it
- **`apps/swag`**: Swag Worker, its D1 vault, and public intake adapters

### Foundation and operations

- **`packages/capability`**: `defineContract`, `implement`, and every projection
- **`packages/core`**: shared contracts, job-shaped ports, and the `inspectFile` example with its lifecycle machine
- **`packages/spec`**: dev-only Spock checks and deterministic Effect replay
- **`packages/check-harness`**: verdict schema and runner for deploy checks and judge evals
- **`packages/deploy`**: deployment driver, live checks, receipts, rollback, and state copy

### Site cartridges

Each one plugs into `apps/site` through one seam file. `apps/catalog` and `apps/swag` plug in the same way.

- **`packages/agent-front-door`**: hosted HTTP, MCP, A2A, and discovery routes
- **`packages/code-mode`**: Code Mode host and isolated Worker sandbox
- **`packages/crash`**: private crash-trace archive
- **`packages/events`**: request analytics behind core's `EventSink` port
- **`packages/flags`**: typed flags, evidence ladders, and an audited ledger
- **`packages/interest`**: signup, confirmation, delivery, and retention
- **`packages/learn-feedback`**: device approval and signed-in feedback on learn cards
- **`packages/observability`**: private tracing, request logs, and redacted incidents
- **`packages/tarpit`**: records scanners that probe for leaked secrets; decoys and traceable canaries stay off until the stage changes
- **`packages/workshop`**: isolated workshop directory and attendee help desk

### Adapters and infrastructure

- **`packages/auth`**: Better Auth over the chosen database vendor
- **`packages/database`**: `RunLog` and the D1 or Hyperdrive Postgres choice
- **`packages/basin`**: shared R2, Pipelines, and Iceberg declarations
- **`packages/intake-live`**: live tickets, sealed answers, erasure, and abuse scoring for intake
- **`packages/subscriber-delivery`**: external subscriber intake and confirmation adapter
- **`packages/judge-router`**: rules-first decision routing with a shadow judge, admission ledger, recorded-answer replay, and eval check
- **`packages/workload-identity`**: checks which GitHub run, Vercel project, or Supabase account is calling, from a signed token
- **`packages/turbo-cache`**: remote Turbo cache declaration
- **`packages/tunnel`**: Cloudflare Tunnel for one loopback origin; the Stack does not deploy it
- **`packages/devtools`**: local recording, replay, and diffing of capability calls
- **`packages/warm-check`**: warm type checks and pinned declaration lookups for agents, behind the CLI's `--devtools`

### Content and interface

- **`packages/lore`**: public content graph, traversal service, and wiki compiler
- **`packages/learn`**: concept deck and learning lifecycle
- **`packages/code-snippets`**: build-only, source-checked code excerpts
- **`packages/og`**: build-only social cards
- **`packages/motion`**: easing, tweens, springs, and interpolation, with an optional Effect UI adapter

### Domain models with a server

- **`packages/catalog`**: Catalog items, suggestions, and feedback
- **`packages/decision-domain`**: a person's decision inbox, with one table of who may propose, open, and answer
- **`packages/memes`**: meme template lore, rights, and takedowns
- **`packages/standards`**: repository standards parity and recovery drills
- **`packages/swag`**: Swag requests, Shelf inventory, and Lean proofs
- **`packages/vendor-watch`**: changes to external vendor surfaces

### Cartridges rat-stack does not mount

A private host or downstream project composes these.

- **`packages/burner-mail`** gives our test accounts short-lived addresses through its own CLI, HTTP API and fleet MCP.
- **`packages/box-modeling`**: box modelling over reference pictures, in typed, undoable moves
- **`packages/decision`**: one decision card, from a person's choice to a receipt, with undo and safe retry
- **`packages/iphone`**: private phone reads and guarded acts
- **`packages/loops`**: open-loop decisions and replay
- **`packages/broadcast-drafts`**: versioned mail drafts, card approvals, scheduled handover and host and sender conformance checks
- **`packages/mailwatch`**: watched-sender notices for a named desk
- **`packages/mailwatch-gmail-mirror`**: read-only Gmail mirror source for Mailwatch
- **`packages/private-wiki`**: access-gated wiki for a private corpus
- **`packages/wiki`**: revisioned public wiki model
- **`packages/x`**: read-only X lookups

The [Ratcam cartridge](https://github.com/joelhooks/ratcam/tree/main/packages/ratcam) lives in Ratcam's own repo and drives its on-camera puppet from the CLI, MCP and code mode. It isn't on npm. With `produce`, the permission that changes the set, it's meant for one trusted computer.

`.agent_sources/` holds shallow upstream mirrors after you run `pnpm vendor:agent-sources`. Git ignores the clones.

## Try the example CLI

The included `stats` command counts bytes, Unicode characters, words, and lines in a file:

```sh
pnpm cli stats README.md
pnpm cli stats README.md --json
```

After `pnpm build`, you can run the built entrypoint directly:

```sh
node apps/cli/dist/cli.js stats README.md
```

The same capability on the other surfaces:

```sh
pnpm cli openapi                 # OpenAPI 3.1 document for the REST projection
pnpm cli serve --port 3000       # POST /inspectFile, GET /openapi.json, GET /docs
pnpm cli mcp                     # MCP server over stdio, one tool per capability
pnpm cli mcp --code-mode         # MCP server with two tools: search and execute
pnpm cli catalog --types         # the `tools` declarations a code-mode program sees
```

Code mode is another projection. The model gets `search` for ranked matches with TypeScript signatures and `execute` for JavaScript with `tools` in scope. The program runs in a fresh Node subprocess under `--permission`. It cannot touch the file system or spawn processes. To call the host, it uses `tools.<name>(input)`. The host validates the input schema and runs the same handler used by every other surface. Node's permission model allows network egress. Put a Worker or Deno runtime behind the same `Sandbox` service to isolate the network too.

`packages/capability/src` is where a capability becomes a `Command`, an `HttpApiEndpoint`, a `Tool`, and a catalog entry. `packages/core/src/inspect-file.ts` supplies the CLI's example capability. Hosted content has its own registry in `apps/site/src/capabilities/index.ts`. Provider adapters stay outside core (`rat-stack-boundaries/no-core-adapters`); apps provide them to core's job-shaped ports at composition. Add another to `capabilities`, then verify every projection you keep; CLI command registration lives in `apps/cli/src/command.ts`.

## What is in the stack?

- **pnpm workspaces + Turborepo `2.11.13`**: cached `typecheck` / `test` / `build` across packages from day one.
- **Effect `4.2.2`**: typed runtime, errors, filesystem service, and the three surfaces the capabilities project onto: `effect/cli`, `effect/http-api` (with `OpenApi.fromApi`), and `effect/ai` (`Toolkit` + `McpServer`).
- **`@effect/platform-node` `4.2.2`**: Node-backed services; keep adapter and core pins matched.
- **TypeScript `7.1.2`**: strict module and index-access checks.
- **tsrs `7.1.0`**: experimental compiler targeting TypeScript `7.1.2` for `typecheck:fast`. It still has no Effect diagnostics; use `typecheck` or `check` for those.
- **XState `6.0.0-beta.15`**: real lifecycle states; do not replace those with boolean soup.
- **`@xstate/effect` `1.0.0-beta.7`**: the official XState v6 to Effect 4 bridge: `createEffectActor` runs a machine as a scoped Effect, `createEffectLogic` makes Effects into actors with typed failures and requirements. `packages/core/src/inspect-machine.ts` is the example.
- **Alchemy `2.0.0-beta.87`**: [Infrastructure as Effects](https://alchemy.run): `apps/infra/alchemy.run.ts` is the Stack; cloud providers come from `@alchemy.run/cloudflare`, `@alchemy.run/drizzle`, and `@alchemy.run/sql`; `pnpm infra:plan` / `infra:deploy` / `infra:destroy`; auth via `pnpm alchemy profile edit`.
- **Cloudflare Tunnel cartridge ([`@rat-stack/tunnel`](https://github.com/joelhooks/rat-stack/tree/main/packages/tunnel))**: optional Alchemy declaration for one loopback origin, with ordered ingress, a host-specific cache bypass, and proxied DNS. The connector token stays out of Alchemy state. Rat-stack does not deploy a tunnel.
- **Effect UI (`effect/ui`, `effect/ui/html`, `effect/ui/kit`)**: the web UI. Vite builds browser entries, bundles the Worker `fetch` entry, and prerenders public HTML through it. Alchemy's `Cloudflare.Website.Vite` deploys both. Each document ships its own hydration props and state. See [Web](https://ratstack.sh/systems/web).
- **Oxlint + Ultracite + Oxfmt**: native lint and format.
- **Vitest `5.1.2` + `@effect/vitest` `4.2.2`**: `it.effect` and `it.layer` for every Effect test; running Effects by hand in a test file is a lint error.
- **`@effect/tsgo` `0.79.0`**: runs TypeScript and Effect diagnostics in `typecheck` and `check` through `effect-tsgo tsrs`. Effect warnings fail because `ignoreEffectWarningsInTscExitCode` stays false. It also patches TypeScript 7 in `prepare` for `typecheck:tsc`. Patched `tsc` runs through parity on checker bumps, not on every CI run. Report any checker disagreement.
- **varlock `1.25.0`**: `.env.schema` declares every variable with `@env-spec` decorators; `pnpm check` runs `varlock load`, secrets stay in gitignored `.env.local`.
- **Vendored agent sources**: Effect, [effect-solutions](https://github.com/kitlangton/effect-solutions), XState, [Alchemy](https://github.com/alchemy-run/alchemy), and [Better Auth](https://github.com/better-auth/better-auth) via `./scripts/vendor-agent-sources.sh`, each at the ref its workspace pin names (not x-algorithm; that stays app-specific).
- **Agent fence**: Lefthook checks the staged tree before a commit. Pi, Cursor and Claude hooks block `git … --no-verify`.

Every dependency is pinned exactly. Review pin upgrades as stack changes.

## Commands

- **`pnpm typecheck`**: Check TypeScript and Effect diagnostics with `effect-tsgo tsrs`
- **`pnpm typecheck:tsc`**: Run patched TypeScript `7.1.2` / `@effect/tsgo` `0.79.0`; runs at checker bumps, not in CI
- **`pnpm typecheck:fast`**: Fast feedback with tsrs; no Effect diagnostics; `pnpm check` stays the gate
- **`pnpm typecheck:parity`**: Compare `effect-tsgo tsrs` and patched `tsc` errors and exit verdicts, including `TS377xxx`; also compare plain tsrs with Effect-only codes excluded
- **`pnpm bump:checkers`**: Bump both exact checker pins to npm latest, report whether the bundled and plain tsrs versions match, and run both parity pairs
- **`pnpm check`**: Typecheck, check formatting, and run type-aware linting
- **`pnpm fix`**: Apply Oxfmt and safe Oxlint fixes
- **`pnpm test`**: Run the Vitest suite once
- **`pnpm build`**: Compile package outputs
- **`pnpm cli -- ...`**: Build and run the CLI
- **`pnpm vendor:agent-sources`**: Clone core lib mirrors
- **`pnpm turbo run check test build --summarize`**: Cached verification pipeline with a run summary
- **`pnpm turbo:summary --surface local`**: Print JSONL cache telemetry from `.turbo/runs/*.json`

### Pre-commit hook

`pnpm exec lefthook install` installs the hook; `prepare` also runs it. The hook installs from the local pnpm store in a disposable checkout. It leaves your working tree, index and `node_modules` alone. If dependencies are missing from the store, run `pnpm install --frozen-lockfile` before retrying the commit.

Turbo checks and tests affected workspaces and their dependents, plus root lint. Shared root inputs such as the lockfile or `turbo.json` trigger the full graph. The hook prints its Turbo summary path. CI, the manual `pnpm turbo run check test build --summarize` gate, and ship scripts still validate the whole repo.

Run `node scripts/prove-staged-precommit.ts` to rerun the staged/unstaged, dependent, root input and interrupt checks and measure warm hook times. It makes its own clone and prints the evidence directory.

### Measure the CI/CD loop

Turbo and our `alchemy-turbo-cache` cartridge are core CI/CD infrastructure. Every CI/CD path must run build, check, and test work through Turbo and leave a run summary. Pass `--summarize` or set `TURBO_RUN_SUMMARY=true`. CI and the uncached nightly already enable summaries. Deploy and local callers must enable them explicitly.

Only two jobs may use the [`turbo-cache-writer` GitHub Environment](https://github.com/joelhooks/rat-stack/blob/main/packages/turbo-cache/README.md) and upload artifacts. Restrict the Environment to the `main` branch and store `TURBO_TOKEN` there. In each job, set `TURBO_TOKEN` only in the environment of the single step that runs `pnpm turbo run`.

- CI's `main` job requires `on.push.branches: [main]` and `if: github.event_name == 'push' && github.ref == 'refs/heads/main'`.
- The uncached nightly's `checks` job requires `if: github.ref == 'refs/heads/main'` for both scheduled and manual runs.

All other jobs may reference only `TURBO_READER_TOKEN` and `TURBO_REMOTE_CACHE_SIGNATURE_KEY`. GitHub sends every referenced secret to the job's runner. The required PR `checks` job uses `TURBO_CACHE=local:rw,remote:r` to read and verify signed artifacts. With an empty reader secret it uses only the local cache. Deploy, local and agent gates do not use the reader yet.

[`workflow-credentials.test.ts`](https://github.com/joelhooks/rat-stack/blob/main/packages/core/test/workflow-credentials.test.ts) checks every workflow. Set top-level permissions to exactly `contents: read`. Only the npm publish job on `ratstack-v*` tags may add `id-token: write`. Pin external actions to a commit SHA or image digest. Keep secrets out of workflow and job `env`, name secrets literally and omit `secrets:` and `with:` when calling other workflows.

Content generation caches its generated modules, document fences, content assets, reader source, and mentions report. Alchemy's local state and bundles are runtime artifacts, not source inputs. Root lint still waits for generation so a clean checkout has the generated modules.

The flags compiler is cacheable. Its `check:expiry` prerequisite stays uncached and runs before every Turbo build that consumes flags, including check and test paths. Direct package builds keep the same check through `prebuild`. The check runs from typed source; TypeScript rewrites its relative `.ts` import when emitting the compiled entry.

`pnpm turbo:summary --surface local` prints one JSON line per run. Use `pr`, `main`, or `nightly` for those surfaces. An optional directory replaces `.turbo/runs`; `--ref` supplies the current job's ref when Git checks out a detached head. Without it, each row keeps the summary's own Git branch and SHA.

Rows include the run ID, SHA, ref, surface, task count, local and remote hits, misses, hit rate, wall time in milliseconds, exit code, and the five slowest tasks. Task times measure execution or cache replay, not estimated time saved. Tasks without commands do not count. Missing execution times remain unknown. Turbo can label a disabled-cache task as a miss; use the raw summary to inspect its cache setting.

CI adds the JSONL to the job summary and uploads it with the raw Turbo artifacts. The desk watches the trend across content-only changes, package changes, and no-op reruns. Compare the same command, concurrency, and cache conditions before and after a change. Keep failures and retries visible. The reporter omits commands, environment values, users, and local paths, warns on missing or unsupported artifacts, and never changes the check result. It adds no storage service.

## Agentic surface

Every clone includes `AGENTS.md` for repo law and commands, `CLAUDE.md` as Claude Code's pointer to that law, and `VISION.md` for project intent. Source mirrors live under `.agent_sources/` after you run the vendor script. Repo-local Pi extensions belong in `.pi/extensions/`.

## Copy the whole template

When you do want a full copy instead of borrowed parts, start from the template:

```sh
gh repo create <name> --template joelhooks/rat-stack
```

Clone the new repository in full, then install it and record its history:

```sh
pnpm install
pnpm sources:fetch
pnpm git-snapshot
git add .brain/data/git-snapshot.json
git commit -m "chore: snapshot this repository's history"
```

`pnpm sources:fetch` imports missing pinned source commits from the configured repository remotes once, including in template children. Generation reads only local Git objects and never fetches. Re-run the command when adding a new pin that is not present locally.

A repository created from the template starts with one squashed commit, so the template's Git snapshot no longer matches its history. `pnpm git-snapshot` rebuilds it, and the content build passes once that commit lands. A `--depth 1` clone stops the content build, because the page history needs the whole branch.

Rename the workspace package names before you build on the example. These are examples, not the full package inventory:

- `package.json`: `rat-stack`
- `apps/cli/package.json`: `@rat-stack/cli`
- `apps/infra/package.json`: `@rat-stack/infra`
- `apps/site/package.json`: `@rat-stack/site`
- `packages/capability/package.json`: `@rat-stack/capability`
- `packages/core/package.json`: `@rat-stack/core`

Rename the `bin` entry in `apps/cli/package.json`, the root command in `apps/cli/src/command.ts`, and the version in `apps/cli/src/version.ts`. Replace the scope `@rat-stack` in imports, manifests, the lockfile, scripts and tests. Include bare directories like `node_modules/@rat-stack` and escaped paths like `@rat-stack\/database`. Leave longer names like `@rat-stack-tools` and repository URLs alone. Run this search before and after the rename:

```sh
rg --hidden -l '@rat-stack([^[:alnum:]_.~-]|$)' -g '!.git/**' -g '!node_modules/**' -g '!.agent_sources/**' -g '!.brain/data/git-snapshot.json' .
```

A new scope changes line lengths, so run the formatter once after the rename:

```sh
pnpm fix
```

Replace `inspectFile` in `packages/core` with one useful capability. Add it to `capabilities`, then verify each surface you keep. Rewrite the Project law, Architecture, and Boundaries sections of `AGENTS.md` and the top of `.pi/APPEND_SYSTEM.md`; they describe rat-stack until you do. Keep expected failures typed and map them to deliberate exit codes.

`apps/site` is the public site and Worker. `apps/infra` is its Alchemy Stack. The browser reader and content build also depend on `apps/site`; deleting those directories alone is not a supported cut. Trace the dependencies in Keep or cut first. If you keep the site, change the Cloudflare Zone name and the DNS names and targets derived from it in `apps/infra/alchemy.run.ts`. Change the Worker domain and redirects in `apps/site/src/worker.ts`. Choose an Alchemy stage for each plan or deploy. The stage is a command-line choice, for example `--stage <stage>`. Configure credentials with:

```sh
pnpm alchemy profile edit --add Cloudflare
```

Run the acceptance gate before the first push:

```sh
pnpm turbo run check test build
```

## What it promises and how to check

- One capability reaches every kept surface. Proof: `packages/capability/test/to-command.test.ts`, `packages/capability/test/to-http-api.test.ts`, `packages/capability/test/to-toolkit.test.ts`, `packages/capability/test/to-code-mode.test.ts`, and `apps/cli/test/cli.e2e.test.ts`.
- Schemas are the contract. Proof: `packages/capability/test/catalog.test.ts`, `packages/capability/test/to-http-api.test.ts`, and `packages/capability/test/to-toolkit.test.ts` check derived JSON Schema and typed failures.
- A fresh sandbox isolates model code. The Node sandbox has a 10-second wall-clock limit and a 1-second limit per synchronous evaluation. Both run inside the child. Scope close and interruption send SIGTERM, then SIGKILL after 250 milliseconds. Stdin EOF, a lost parent, or a failed protocol write ends the child. Child-process imports remain blocked. Proof: `packages/capability/test/sandbox.test.ts` checks isolation and VM budgets; `sandbox-lifetime.test.ts` and `sandbox-orphan.test.ts` check deadlines, parent death, and process-group cleanup.
- Rate limits fail closed. Proof: `apps/site/test/worker.test.ts` checks 429 responses before another execute worker starts and when the global limit denies.
- Markdown is the default machine representation. Proof: `apps/site/test/worker.test.ts` checks Markdown without `Accept: text/html` and HTML only when requested.

## Keep or cut

Choose a feature cut below. Combined package names mean the dependent features go together; the Keep entries name shared build dependencies, not independent removal recipes. After each cut, update the package list in `AGENTS.md` and run `pnpm install`, `pnpm fix`, `pnpm git-snapshot`, and `pnpm turbo run check test build`. For projection cuts, trim `packages/capability/src/index.ts` too. These are local-source cuts, not instructions to destroy deployed resources or data.

- **Only the CLI**:
  - Keep: `packages/capability/src/contract.ts`, `packages/capability/src/implement.ts`, `packages/capability/src/to-command.ts`, `call-watch.ts`, `actor-watch.ts`, every dependency imported by retained code, and their tests; all of `packages/core`; the `toCommand` composition in `apps/cli/src/surfaces.ts`
  - Delete: unused projections and their matching tests after tracing the retained imports; unused compositions in `apps/cli/src/surfaces.ts`; the `catalog`, `openapi`, `serve`, and `mcp` commands in `apps/cli/src/command.ts`; `apps/cli/test/serve.test.ts` and the MCP and catalog cases in `apps/cli/test/cli.e2e.test.ts`
- **No code mode**:
  - Delete: `packages/capability/src/catalog.ts`, `packages/capability/src/code-mode.ts`, `packages/capability/src/sandbox-error.ts`, `packages/capability/src/sandbox-service.ts`, `packages/capability/src/sandbox-subprocess.ts`, and `packages/capability/src/to-code-mode.ts`; `packages/capability/test/catalog.test.ts`, `packages/capability/test/sandbox.test.ts`, `packages/capability/test/sandbox-lifetime.test.ts`, `packages/capability/test/sandbox-orphan.test.ts`, `packages/capability/test/sandbox-watchdog.test.ts`, `packages/capability/scripts/sandbox-lifetime-proof.mjs`, and `packages/capability/test/to-code-mode.test.ts`; the `./sandbox` and `./code-mode` exports in `packages/capability/package.json`; `codeMode` and `mcpServer.codeMode` in `apps/cli/src/surfaces.ts`; the `catalog` command and the `--code-mode` flag in `apps/cli/src/command.ts`; the code-mode and catalog cases in `apps/cli/test/cli.e2e.test.ts`
- **No HTTP**:
  - Delete: `packages/capability/src/to-http-api.ts`, `packages/capability/src/http-api.ts`, and their tests; the `./http-api` export in `packages/capability/package.json`; `http`, `routes`, and `webServer` in `apps/cli/src/surfaces.ts`; the `openapi` and `serve` commands; `apps/cli/test/serve.test.ts`; the OpenAPI case in `apps/cli/test/cli.e2e.test.ts`
- **No MCP**:
  - Delete: `packages/capability/src/to-toolkit.ts`, `packages/capability/src/toolkit.ts`, their test, and `packages/capability/test/mcp-harness.ts`; the `./toolkit` export in `packages/capability/package.json`; `tools` and `mcpServer` in `apps/cli/src/surfaces.ts`; the `mcp` command; the MCP cases in `apps/cli/test/cli.e2e.test.ts`. Code mode imports from `packages/capability/src/to-toolkit.ts`, so cutting MCP cuts code mode too
- **Default flags only**:
  - Keep: Core's `Flags` port and declarations
  - Follow the removal procedure in `packages/flags/README.md`. The site and CLI read declared defaults. The unavailable ledger refuses flips and evidence.
- **No analytics**:
  - Follow the removal procedure in `packages/events/README.md`. The Worker serves without visitor cookies or capture work.
- **No authenticated learner feedback**
  - Follow [the removal steps](https://github.com/joelhooks/rat-stack/blob/main/packages/learn-feedback/README.md#remove-the-cartridge). The public deck and anonymous `send_feedback` remain available.
- **No account auth or database (including browser dev identity)**
  - Remove authenticated learner feedback first. Delete `packages/auth` and `packages/database`, then remove `@rat-stack/auth` from the web manifest.
  - Delete: `apps/web/src/dev/{client,features,devtools}`, `apps/web/test/overlay{,-entry,.scene}.test.ts`; the overlay and recording cases in `apps/web/test/dev-server.test.ts` and the development-build case in `apps/web/test/production-bundle.test.ts`. Keep its production no-leak check
  - Change: replace `devtoolsRoutes` with `contentRoutes` from `./content-routes.js` in `apps/web/src/dev/backend.ts`; point the `development` condition of `#devtools-overlay` at `./src/client/no-devtools.ts`; remove `@rat-stack/devtools` and `@effect/ui-devtools` from `apps/web/package.json` and remove `@effect/ui-devtools` and `src/dev/client/entry.ts` from Vite's `optimizeDeps`
  - Change: in `packages/core/test/boundaries-rule.test.ts`, remove the auth-only `testPeople` fixture; replace `authDistribution` with a `devtools` import from `@rat-stack/devtools/dist/index.js`, and `authBarrel` with a `packages/core/src` re-export from `@rat-stack/devtools`. Keep their refusal assertions. Remove auth test people from the allowed dev fixture
  - Remove the two database excerpt fences from `.brain/resources/lore/scopes-own-resources.mdfx` and refer to its linked source instead
  - Then: `pnpm install`, `pnpm git-snapshot`, and `pnpm turbo run check test build`
  - Keep: the unused `AUTH_ENABLED` schema/fingerprint input can stay. `WEB_BOT_AUTH_ENABLED` and `WEB_BOT_AUTH_PRIVATE_JWK` protect a different interface; do not remove them with account auth. Never replace protected feedback with an unauthenticated writer
- **No warm type checks (`packages/warm-check`)**:
  - Follow [the removal steps](https://github.com/joelhooks/rat-stack/blob/main/packages/warm-check/README.md#remove-the-cartridge). `--devtools` keeps its `rat_*` tools, and `pnpm check` stays the gate
- **No devtools (keep the CLI and browser reader)**:
  - First: remove `packages/warm-check` with the entry above, because only `--devtools` exposes it. Then delete `apps/cli/src/warm-check.ts` and, in `apps/cli/src/surfaces.ts`, its import, `devtoolsHttpCapabilities` and `devtoolsCliCapabilities`
  - Delete: `packages/devtools`; its dependencies in `apps/cli/package.json`, `apps/web/package.json`, and `packages/auth/package.json`; `apps/web/src/dev/{client,features,devtools}`; `apps/web/test/overlay{,-entry,.scene}.test.ts`; `packages/auth/test/devtools.test.ts`, which tests recorder/identity integration
  - Change: in `apps/cli/src/surfaces.ts`, remove `DEVTOOLS_MCP_PATH`, `withDevtools`, `toolkitServer`, `devtoolsRoutes`, `devtoolsWebServer`, and `mcpServer.{devtools,devtoolsCodeMode}`; remove their `AnyCapability`, `Effect`, and recorder imports. In `apps/cli/src/command.ts`, remove `devtoolsFlag`, both `devtools` options and handler branches, the devtools URL log, and the `SERVE_HOST`/`DEVTOOLS_MCP_PATH`/`devtoolsWebServer` imports. `serve` becomes `({ port }) => Layer.launch(webServer(port))`; MCP still selects `mcpServer.codeMode` or `mcpServer.tools` through an expression arrow
  - Change: replace `devtoolsRoutes` with `contentRoutes` from `./content-routes.js` in `apps/web/src/dev/backend.ts`; point the `development` condition of `#devtools-overlay` at `./src/client/no-devtools.ts`; remove `@effect/ui-devtools` from the web manifest and remove it and `src/dev/client/entry.ts` from Vite's `optimizeDeps`
  - Change: remove the browser overlay case and the recorder cases in `apps/cli/test/{serve,cli.e2e}.test.ts` and `apps/web/test/dev-server.test.ts`, and the development-build positive control in `apps/web/test/production-bundle.test.ts`. Remove the unused recorder and `devtoolsRoutes` imports and the `decodeDevtoolsCall` decoder; keep ordinary REST, MCP, RPC, and production no-leak checks
  - Change: in `packages/core/test/boundaries-rule.test.ts`, replace removed recorder fixtures with retained `@rat-stack/auth/devtools` test-person fixtures (`ratTestPerson as devtools`, and `typeof import("@rat-stack/auth/devtools").runAsPerson` for the type import). Drop the recorder from the allowed dev wiring fixture. Use `inspectFileContract` from `@rat-stack/core/contracts` for the browser-safe fixture and `inspectFile` from `@rat-stack/core` for the rejected browser-handler fixture. Keep every boundary assertion
  - Then: `pnpm install`, `pnpm git-snapshot`, and `pnpm turbo run check test build`
  - Optional: keep auth's unmounted test-person helpers and capability's no-op observer ports. Removing the recorder does not require deleting the ports used by handlers and machines
- **No live signup**. Follow [the Interest removal recipe](https://github.com/joelhooks/rat-stack/blob/main/packages/interest/README.md#remove-the-cartridge). Keep unsubscribe forwarding, retired endpoints and the shared IP limiter in the site. Preserve both Durable Object namespaces until the owner approves a retention plan.
- **No site cartridge (choose any)**:
  - Follow the removal section for [agent-front-door](https://github.com/joelhooks/rat-stack/blob/main/packages/agent-front-door/README.md#remove-the-cartridge), [catalog](https://github.com/joelhooks/rat-stack/blob/main/apps/catalog/README.md#remove-the-cartridge), [code-mode](https://github.com/joelhooks/rat-stack/blob/main/packages/code-mode/README.md#remove-the-cartridge), [crash](https://github.com/joelhooks/rat-stack/blob/main/packages/crash/README.md#remove-the-cartridge), [observability](https://github.com/joelhooks/rat-stack/blob/main/packages/observability/README.md#remove-the-cartridge), [swag](https://github.com/joelhooks/rat-stack/blob/main/apps/swag/README.md#remove-the-cartridge), [tarpit](https://github.com/joelhooks/rat-stack/blob/main/packages/tarpit/README.md#remove-the-cartridge), or [workshop](https://github.com/joelhooks/rat-stack/blob/main/packages/workshop/README.md#remove-the-cartridge). Events, flags, interest, and learner feedback have their own entries here
  - Proof: `packages/core/test/cartridge-removal.test.ts` typechecks the site without each cartridge and rejects a leftover import
  - Keep: `packages/catalog` and `packages/swag` can stay without their servers. Swag's operator scripts and Lean proofs use the model directly
- **No unmounted cartridge (choose any)**:
  - Delete: `packages/box-modeling`, `packages/decision`, `packages/iphone`, `packages/loops`, `packages/private-wiki`, `packages/tunnel`, `packages/wiki`, `packages/x`, or `packages/mailwatch-gmail-mirror`. No other workspace depends on them. Delete `packages/mailwatch` only after its Gmail mirror adapter
  - Change: remove the package's entries from `scripts/cartridge-seams.ts`, `scripts/turbo-inputs-source.ts`, `oxlint.config.ts`, and `tools/oxlint/landmines/baseline.json` where present. For Mailwatch, also remove its step from `packages/capability/scripts/check-lean.ts`. For Tunnel, remove its entry from `apps/site/scripts/cartridges.ts`. For Decision, remove its `SPEC.md` entries and lower the counts in `packages/core/test/spec-ledger.test.ts` and `apps/site/test/worker-runtime-init.test.ts`
- **No steward (`steward`, `standards`, and `vendor-watch` together)**:
  - Delete: `apps/steward`, `packages/standards`, `packages/vendor-watch`, and `.brain/areas/steward.mdfx`. The Stack does not deploy them
  - Change: remove the steward entries from `scripts/turbo-inputs-source.ts` and `tools/oxlint/landmines/baseline.json`
- **No meme catalog (`apps/memes` and `packages/memes` together)**:
  - Switch `apps/infra/src/memes.ts` to re-export from `./memes-off.js`, then delete `apps/memes` and `packages/memes`, plus `@rat-stack/memes-server` in `apps/infra/package.json`
  - Change: remove the memes entries from `scripts/cartridge-seams.ts`, `scripts/turbo-inputs-source.ts`, and `tools/oxlint/landmines/baseline.json`
  - Proof: `apps/infra/test/stack-removal.test.ts` typechecks the Stack without `@rat-stack/memes-server`, checks its declared resources, and rejects a leftover import
  - Keep: production retains the Worker and the image bucket. Read the [recovery notes](https://github.com/joelhooks/rat-stack/blob/main/apps/memes/README.md#check-and-recover) before changing a live deployment
- **No signed-token caller check (`packages/workload-identity`)**. Delete the package and its entries in `AGENTS.md`, this file, and `PROVENANCE.md`, then run `pnpm install`. No other workspace depends on it.
- **No remote Turbo cache**. Follow [the removal steps](https://github.com/joelhooks/rat-stack/blob/main/packages/turbo-cache/README.md#remove-the-cartridge).
- **No social cards**. Follow [the cut recipe](https://github.com/joelhooks/rat-stack/blob/main/packages/og/README.md#keep-or-cut) for `packages/og`.
- **No deployment driver (`deploy`)**:
  - Delete: `packages/deploy`, `scripts/deploy-build.ts`, and `scripts/deploy-preview.sh`; the root `package.json` scripts `deploy:plan`, `deploy:prod`, `deploy:preview`, `deploy:preview:destroy`, `deploy:rollback`, and `state:copy`
  - Change: remove the three `packages/deploy` excerpt fences from `.brain/resources/lore/http-responses-need-validation.mdfx`; change “the in-memory fixture below” to “the in-memory fixture in the linked source”. Keep its historical source links
  - Then: `pnpm install`, `pnpm git-snapshot`, and `pnpm turbo run check test build`
  - Keep: `check-harness` while retaining `deploy` or `judge-router`. Deployment contracts, checks, receipts, and machines import its verdicts, and so does `@rat-stack/judge-router/check`. Delete `packages/check-harness` once both are gone. This cut removes the deployment driver, rollback receipts, preview driver, and state-copy command; it does not remove `apps/infra` or run a deployment
- **No cloud stack (`infra`, after the deployment-driver cut)**:
  - Delete: `apps/infra`; the root `package.json` scripts `alchemy`, `infra:deploy`, `infra:destroy`, `infra:dev`, and `infra:plan`; the `apps/infra/alchemy.run.ts` excerpt fences in `skills/learn-rat-stack/SKILL.md` and `skills/learn-alchemy/SKILL.md`
  - Change: replace `apps/infra/package.json` with `apps/site/package.json` in `apps/site/scripts/generate-content.ts`, `apps/site/test/component-registry.test.ts`, and the `ALCHEMY_VERSION` read in `scripts/vendor-agent-sources.sh`. The site already pins the same Alchemy version. Change that script's source-pin explanation from `apps/infra` to `apps/site`
  - Change: in `packages/core/test/boundaries-rule.test.ts`, replace the `@rat-stack/infra` browser-import fixture with `../../../../infra/alchemy.run.ts`. Keep its rejection assertion; the deleted package alias no longer resolves, but the reserved infra-path boundary still applies
  - Then: `pnpm install`, `pnpm git-snapshot`, and `pnpm turbo run check test build`; `bash -n scripts/vendor-agent-sources.sh` checks the adapted source-fetch script. This combined cut removes `infra` and `deploy`; it leaves the Worker declarations and content build available without a deployment Stack
- **No CLI (keep browser devtools and hosted interfaces)**:
  - Delete: `apps/cli`, `.github/workflows/ratstack-publish.yml`, and the root `package.json` script `cli`. This also removes the published `ratstack` bin
  - Change: in `scripts/acceptance-cold-clone.sh`, wrap the CLI help, HTTP, MCP, and catalog smoke steps after the full gate in `if [[ -f apps/cli/package.json ]]; then` … `fi`. Keep cold install, workspace rename, capability registration, and the full gate; they still apply without the CLI
  - Change: remove all `apps/cli` excerpt fences from `skills/learn-rat-stack/SKILL.md` and `.brain/resources/lore/{structure-effect-by-domain,one-schema-three-surfaces,layers-make-dependencies-explicit,error-model,effect-basics}.mdfx`. Keep historical source links. In `apps/site/test/worker.test.ts`, keep `packages/core/src/inspect-file.ts` as the pinned-excerpt link fixture and remove only `apps/cli/src/surfaces.ts` from that path list
  - Then: `pnpm install`, `pnpm git-snapshot`, and `pnpm turbo run check test build`; `bash -n scripts/acceptance-cold-clone.sh` checks the adapted shell script
  - Optional: delete `packages/warm-check`, because the CLI is its only mount. Keep `packages/devtools` for the browser overlay. Keeping HTTP, MCP, and code mode in Mischief does not require the local CLI
- **Keep `lore` with the hosted content graph**: `apps/site/src/content-store.ts` builds its graph through `LoreGraph`; `apps/site/scripts/generate-content.ts` consumes its graph schemas. Cutting the package without replacing those callers loses graph-backed content queries and the content build. Remove the graph feature first; this is not an independent package cut
- **Keep `code-snippets` with the teaching-content build**: `apps/site/scripts/{code-pipeline,generate-content,git-snapshot,doc-fences}.ts` use its schemas, source adapters, and excerpt pipeline. Cutting it loses source-checked excerpts, snapshot generation, and documentation-fence checks. Replace that pipeline before deleting the package
- **No live intake (`packages/intake-live`)**: switch `apps/site/src/intake-live.ts` to `@rat-stack/core/intake-off` (proven in `packages/core/test/cartridge-removal.test.ts` and `apps/site/test/cartridge-removal.test.ts`). Keep `intake-live` (and `judge-router`, which it uses for abuse scoring) when you want live signed single-use tickets, sealed answers, and abuse scoring for suggestions, swag, and Interest
- **Keep `basin` with `events` or `intake-live`**: both declare their storage through it
- **Keep `subscriber-delivery` with `interest`**: Interest is the only workspace that depends on it
- **Keep `learn` with the site and CLI**: the site build, `learn-feedback`, and the published `ratstack` package import it
- **Keep `motion` with `web`**: the reader's motion page imports it
- **Keep `spec` with the protocol checks**: `core`, `decision`, `interest`, `judge-router`, and `mailwatch` tests use it, and the site build uses it for the evidence report
- **Keep `web` with the shared reader build**: `apps/site/scripts/reader-*-flags.ts` and `reader-body-document.ts` import reader models, document nodes, and templates from `apps/web`; `generate-content.ts` imports its page copy. `apps/infra/alchemy.run.ts` also composes `Website` and the `WEBSITE` binding. Cutting `apps/web` loses the browser reader and breaks hosted-content generation, not just UI deployment. Separate those shared build inputs first
- **Keep `mischief` (`apps/site`) with the hosted content product**: `apps/web/src/dev/backend.ts` imports its content capabilities and Node layer; `apps/web/src/website.ts` imports its RPC workers. `apps/web/scripts/reader-build.ts` imports its reader-input generators, and `apps/web/package.json` runs its content generator before development. The infra Stack imports its workers. Cutting `apps/site` loses the hosted tools and the reader's generated content/backend. Extract or replace those pieces before deleting the app
- **No XState (only after removing interest and every other lifecycle except file inspection)**:
  - Keep: Keep XState and its bridge while any retained lifecycle imports them
  - Delete: `packages/core/src/inspect-machine.ts` and its test (call `FileInspector.inspect` directly from `packages/core/src/inspect-file.ts`); `xstate` and `@xstate/effect` in `packages/core/package.json`; the compiled `@xstate/effect/oxlint` plugin registration and `xstate-effect/no-inline-effect` rule in `oxlint.config.ts`

`defineContract`, `implement`, and `toCommand` are the minimum that keep `stats` working. The contract module has no dependency on the other projections.

## License

MIT
