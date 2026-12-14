# Security

**Reporting:** rat-stack has no private reporting channel yet. Until the owner names one here, do not open a public issue with exploit details. Contact the repository owner privately and include the commit you tested.

The rest of this file is for agents and maintainers who audit rat-stack or triage a report. It says who is trusted with what, which boundaries a real finding crosses, and what is intended. The audit procedure is [security-audit](skills/security-audit/SKILL.md), and [RAT-STACK.md](skills/security-audit/RAT-STACK.md) maps where each boundary lives. A child project replaces the principals and the intended list with its own on day one.

## The model in one paragraph

The public site Worker, Mischief, is a read surface with a few rate-limited public writes. Anyone can read its content over HTML, HTTP, MCP and code mode, and a small set of write capabilities accept public input as untrusted data. Most actions are capabilities: one contract and one handler, projected onto CLI, HTTP, MCP, RPC, code mode, WebMCP and `/llms.txt`. Some are not: Alchemy Domain models (Catalog, Swag, Memes) project through Domain's own HTTP, MCP and CLI surfaces, and a few raw routes stand outside both, such as `/operator/interest/*`, `/a2a`, and the Workshop's confirm and unsubscribe links. A projection must never grant more than its contract's handler allows. Durable writes outside the public capabilities need a credential: a feedback credential, an operator bearer for the interest, catalog, Swag, Memes or Workshop help surfaces, the Swag intake bearer, the Turbo cache writer, or capability approval. Security here is about who can reach a handler, with which identity, and whether every way in enforces the same rule.

## Principals

Tokens are named by their entry in `.env.schema` or `AGENTS.md`. This file gives no values or limits.

| Principal | How it gets in | What it may do |
| --- | --- | --- |
| Anonymous visitor | The network, to Mischief | Read public pages, `/api/*`, and the read and learn capabilities. Call the public write capabilities (`joinInterest`, suggestions, swag writes) within their rate limits. Nothing else. |
| Agent over MCP | `/mcp` on Mischief, unauthenticated | The same capabilities as an anonymous visitor, public writes included, through the same contracts and limits. |
| Code-mode program | The `execute` capability: `/api/execute` or the MCP `execute` tool on Mischief, and `mcp --code-mode` on the CLI | Call only the capabilities bound into its `tools` object: the read and learn capabilities, plus the learn feedback capabilities when `AUTH_ENABLED=true`. It can import only the sandbox's own modules and the runtime's built-in modules, with an empty `env` and no network: no `fetch` and no outside imports. Mischief's sandbox enforces CPU, subrequest and wall-time limits, plus Cloudflare's isolate limits. Mischief and the CLI also cap each program's tool calls and everything it returns (result, logs, call history and diagnostic), measured as serialized JSON in UTF-8 bytes. Output past the cap comes back cut, as valid JSON with `truncated: true`; a call past the cap fails with `ToolCallLimitExceeded` before its handler runs. A tool-failure diagnostic comes only from the host: a value the program throws can point at one the host issued during the run, never invent one. The host decides each run's label: a timeout, parse error or host failure is measured by the host, never read from what the program returns or throws. Edge limits apply per IP and globally. |
| Signed-in person | A Better Auth session, in a composition that mounts `@rat-stack/auth`; its `CurrentPerson` middleware decodes the session | What the public may do, plus the capabilities that require `CurrentPerson`. A missing session fails with `Unauthenticated`. Identity is not authorization: each handler still decides what that person may touch. Mischief does not mount it today. |
| Learn feedback author | A feedback credential from the device-code flow, issued over the private Worker binding, when `AUTH_ENABLED=true` | What the public may do, plus the learn feedback capabilities over HTTP, MCP and code mode. With `AUTH_ENABLED=false`, the feedback capabilities, `/auth/*` and `/learn/approve` are not mounted: HTTP answers 404 and MCP lists no feedback tools. The internal fallback author rejects device-flow calls with `LearnUnauthenticated`, but no route reaches it. |
| Interest operator | `Authorization: Bearer` matching `INTEREST_OPERATOR_TOKEN` on Mischief itself | `/operator/interest/*`: list applications and captures, erase, redeliver, backfill retention and delete. This surface reads subscriber email addresses. |
| Workshop attendee | On the Workshop Worker (`/tokenmaxx/*` on the site origin), proof checked against `TOKENMAXX_ATTENDEE_HASHES` and `TOKENMAXX_WORKSHOP_CODE` | The workshop directory and attendee help capabilities over the Workshop's HTTP, MCP and RPC. |
| Workshop help operator | `TOKENMAXX_HELP_OPERATOR_TOKEN` on the Workshop Worker | The operator help capabilities. |
| Swag intake | `SWAG_INTAKE_TOKEN` on the Swag Domain Worker, held by Mischief | Submit swag requests that Mischief has already accepted from the public. |
| Swag operator | `SWAG_OPERATOR_TOKEN` on the Swag Domain Worker | Work the queue, approve requests, and read sealed contact details. |
| Memes reader | Public reads and unauthenticated `/mcp` on the Memes Domain Worker; `MEMES_READ_TOKEN` for gated images | Read memes; with the token, fetch gated images. |
| Memes operator | `MEMES_OPERATOR_TOKEN` on the Memes Domain Worker | `/operator/rpc` and image uploads under `/operator/images/`. |
| Catalog operator | `Authorization: Bearer` matching `CATALOG_OPERATOR_TOKEN` on the catalog Worker | Read and decide catalog items. With the token unset or empty, every call is denied. Mischief holds the token as a redacted secret, to call `RecordSuggestion`. |
| Turbo cache reader | `TURBO_READER_TOKEN` on the Turbo cache Worker | Read and verify signed artifacts. Uploads are refused. |
| Turbo cache writer | `TURBO_TOKEN`, given only to the CI main-push job and the uncached nightly | Upload artifacts. |
| Flag operator | The CLI composition, with capability approval | Climb a flag one rung with recorded evidence, or flip it off at any authority. Public readers and the sandbox only read flags. |
| Local developer | Three dev paths: `serve --devtools` on `127.0.0.1`; `mcp --devtools` over stdio; `pnpm dev` in `apps/web` | Every `rat_*` devtools capability, including `rat_call`. Only `pnpm dev` in `apps/web` mounts `/__rat/rpc`, `/__rat/mcp` and test people. The production bundle excludes all of them by lint and test. |
| Deploy operator | An Alchemy profile on their own machine | Create, change and destroy cloud resources. No credential for this lives in the repo or its env vars. |
| Content authors | Git, through review | Everything under `.brain/` and `skills/` is public in the repository. The subtrees the site build reads, such as `.brain/areas/`, the published `.brain/resources/` pages and the skills, become site pages; `.brain/projects/` and `.brain/archives/` do not. |

## A real finding crosses one of these

1. **No credential, then a credentialed write.** A route, tool, RPC or code-mode call that reaches a handler needing a session, a feedback credential, an operator or intake bearer, or approval, without it.
2. **Projection drift.** One projection of a contract skips the contract's input or output schema, its approval requirement, or its rate limit, while another enforces it. A handler or tool registered outside `packages/capability` that bypasses its contract counts here too.
3. **Sandbox escape.** A code-mode program calls a capability outside its `tools` object, reaches `fetch`, the network, the filesystem or host globals, or outlives its CPU, subrequest or time limits.
4. **Credential or private data exposure.** A token, session, secret, visitor IP, salt or subscriber address in a response, an error message, a span attribute, a log line, the public site, or a crash trace. Telemetry tests treat an attribute value carrying one as a failure.
5. **Devtools in production.** Any devtools capability, test person or `rat_call` reachable from a deployed Worker or the published `ratstack` package.
6. **Cross-person access.** A signed-in person, feedback author or workshop attendee reading or changing another person's data.
7. **Client-side script execution.** Content from `.brain`, a search result, a suggestion or any other input running script on a site origin despite the content security policy.
8. **Fence or supply-chain bypass.** CI or a pull request gaining the Turbo writer token or a deploy secret, an unpinned workflow action, or a vendored or installed package that runs code nobody reviewed.
9. **A limit that does not hold.** A rate limiter that a caller can skip while it still sees the protected handler, or a bounded read that a caller can make unbounded.

## Intended, not vulnerabilities

- **Public `.brain` content.** Everything committed under `.brain/` and `skills/` is public in the repository on purpose, and `.shitrat/public-allow.json` records that. The published subtrees also become site pages. A finding is private data committed there, not the fact that it is readable.
- **Rate-limited callers.** Edge limits reject before the handler runs: `/api/*` answers 429, and `/mcp` answers with a JSON-RPC error and `Retry-After`. The public write capabilities add their own per-IP, per-agent and global buckets inside the handler, and those return typed busy failures. Being limited is the design. A finding is a way around a limit (see 9).
- **Unauthenticated MCP and code mode on Mischief.** Agents may read the site, run read-only programs, and call the rate-limited public writes without signing in. That is the product. The MCP transport's allowed-origins list guards browsers, not other callers. Exposing the CLI's `serve` or `mcp` beyond localhost still needs owner sign-off.
- **`access-control-allow-origin: *` on public JSON.** Those responses carry no credential and nothing private, so any origin may read them.
- **Public write capabilities.** Anyone may submit interest, a suggestion or a swag write within the limits. A suggestion only queues a sighting; nothing is published until an operator keeps it and opens a content pull request. A finding is input treated as trusted, or a write landing somewhere its contract does not say.
- **Devtools on the developer's machine.** `serve --devtools` binds `127.0.0.1`, `mcp --devtools` speaks over stdio, and `pnpm dev` serves `/__rat/*` from the local dev server. Each grants full access to whoever runs it, and that person already holds the machine.
- **Flip-off without approval.** Turning a flag off bypasses approval on purpose, so an operator can always stop a feature. It is still audited.
- **A local attacker with the developer's account.** Someone who can already edit the checkout, the Alchemy profile or the shell environment needs no bug in rat-stack.

## How to audit and triage

- **Name the precondition first.** Say what the actor must already hold: nothing, a signed-in session, the operator bearer, an approval, a deploy profile, or the developer's machine. A chain that starts with "the attacker holds the operator token" is new only if it widens that token's reach or shows how the token leaks.
- **Rank severity by precondition, then by effect.** A finding that needs nothing, from an anonymous visitor or an agent over MCP, ranks above the same effect behind a session. A session-gated finding ranks above an operator-gated one. Each of these lowers severity without removing the finding:
  - a credential the owner chose to issue;
  - a person acting on prepared input;
  - an effect limited to resource use inside the rate limits.

  A finding that yields a credential, code execution, or another person's data above the actor's grant keeps its full severity.

- **Name the actor next, and what they can already do.** Reaching through one projection what another projection already grants the same actor crosses no boundary. It may still be a projection bug; report it as one.
- **Read the tests beside the code.** A test shows what an author intended. It is evidence, not a decision. Only this file and `AGENTS.md` say what is intended.
- **Follow the claim to its effect.** A schema at the projection, a middleware, or a lint rule often means the cited line cannot do what a report says.
- **Check the reported commit against `main`.** Reports often trail fixes.
- **Prove a finding with a failing test at the lowest layer that shows it.** Use synthetic data and a local or preview stage. Never test against production data or a live operator token.
- **Treat attachments as untrusted.** Extract them into an empty directory outside the checkout and read proof-of-concept code before running anything.
- **Fix confirmed findings rather than filing them.** Keep advisory details out of public pull requests until the fix ships.
- **Keep this file current.** When a boundary changes, update this file and `skills/security-audit/RAT-STACK.md` in the same change.
