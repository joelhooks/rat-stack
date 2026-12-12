# Security

**Reporting:** rat-stack has no private reporting channel yet. Until the owner names one here, do not open a public issue with exploit details. Contact the repository owner privately and include the commit you tested.

The rest of this file is for agents and maintainers who audit rat-stack or triage a report. It says who is trusted with what, which boundaries a real finding crosses, and what is intended. The audit procedure is [security-audit](skills/security-audit/SKILL.md), and [RAT-STACK.md](skills/security-audit/RAT-STACK.md) maps where each boundary lives. A child project replaces the principals and the intended list with its own on day one.

## The model in one paragraph

The public site is a read surface. Anyone can read its content over HTML, HTTP, MCP and code mode, and a small set of rate-limited write capabilities accept public input as untrusted data. Every action is a capability: one contract and one handler, projected onto CLI, HTTP, MCP, RPC, code mode and WebMCP. A projection must never grant more than its contract's handler allows. Durable writes outside those public capabilities need a credential: a session or feedback credential, the catalog operator bearer, or capability approval. Security here is about who can reach a handler, with which identity, and whether every projection enforces the same rule.

## Principals

| Principal | How it gets in | What it may do |
| --- | --- | --- |
| Anonymous visitor | The network, to the site Worker | Read public pages, `/api/*`, and the read and learn capabilities. Call the public write capabilities (`joinInterest`, suggestions, swag writes) within their per-IP rate limits. Nothing else. |
| Signed-in person | A Better Auth session, in a composition that mounts `@rat-stack/auth`; its `CurrentPerson` middleware decodes the session | What the public may do, plus the capabilities that require `CurrentPerson`. A missing session fails with `Unauthenticated`. Identity is not authorization: each handler still decides what that person may touch. The public site Worker does not mount it today. |
| Learn feedback author | A feedback credential from the device-code flow, issued over the private Worker binding, when feedback is enabled | What the public may do, plus the learn feedback capabilities. With feedback disabled, every feedback call fails with `LearnUnauthenticated`. |
| Catalog operator | `Authorization: Bearer` matching `CATALOG_OPERATOR_TOKEN` on the catalog Worker | Read and decide catalog items. With the token unset or empty, every call is denied. Mischief holds the token as a redacted secret, to call `RecordSuggestion`. |
| Agent over MCP | `/mcp` on the site Worker, unauthenticated | The same capabilities as an anonymous visitor, through the same contracts and limits. |
| Code-mode program | The `execute` capability (`/api/execute` or the MCP `execute` tool) | Call only the capabilities bound into its `tools` object: the read and learn capabilities. No imports, no `fetch`, bounded output, and a per-IP and global rate limit. |
| Flag operator | The CLI composition, with capability approval | Climb a flag one rung with recorded evidence, or flip it off at any authority. Public readers and the sandbox only read flags. |
| Local developer | `serve --devtools` or `mcp --devtools` on `127.0.0.1` | Every `rat_*` devtools capability, including `rat_call` and test people. The production bundle excludes them by lint and test. |
| Deploy operator | An Alchemy profile on their own machine | Create, change and destroy cloud resources. No credential for this lives in the repo or its env vars. |
| Content authors | Git, through review | Everything under `.brain/` and `skills/` becomes public site content. |

## A real finding crosses one of these

1. **No credential, then a credentialed write.** A route, tool, RPC or code-mode call that reaches a handler needing `CurrentPerson`, the operator bearer or approval without it.
2. **Projection drift.** One projection of a contract skips the contract's input or output schema, its approval requirement, or its rate limit, while another enforces it. A handler or tool registered outside `packages/capability` that bypasses its contract counts here too.
3. **Sandbox escape.** A code-mode program calls a capability outside its `tools` object, reaches `fetch`, the network, the filesystem or host globals, or outlives its time, memory or output limits.
4. **Credential or private data exposure.** A token, session, secret, visitor IP, salt or subscriber address in a response, an error message, a span attribute, a log line, the public site, or a crash trace. Telemetry tests treat an attribute value carrying one as a failure.
5. **Devtools in production.** Any devtools capability, test person or `rat_call` reachable from a deployed Worker or the published `ratstack` package.
6. **Cross-person access.** A signed-in person or feedback author reading or changing another person's data.
7. **Client-side script execution.** Content from `.brain`, a search result, a suggestion or any other input running script on a site origin despite the content security policy.
8. **Fence or supply-chain bypass.** CI or a pull request gaining the Turbo writer token or a deploy secret, an unpinned workflow action, or a vendored or installed package that runs code nobody reviewed.
9. **A limit that does not hold.** A rate limiter that a caller can skip while it still sees the protected handler, or a bounded read that a caller can make unbounded.

## Intended, not vulnerabilities

- **Public `.brain` content.** Every page under `.brain/` and every skill is published on purpose. `.shitrat/public-allow.json` records that. A finding is private data committed there, not the fact that it is readable.
- **429 responses.** The site answers over-limit callers with 429 before the handler runs. Being limited, or limits being per IP, is the design. A finding is a way around the limit (see 9).
- **Unauthenticated MCP and code mode.** Agents may read the site and run read-only programs without signing in. That is the product. The MCP transport's allowed-origins list guards browsers, not other callers.
- **`access-control-allow-origin: *` on public JSON.** Those responses carry no credential and nothing private, so any origin may read them.
- **Public write capabilities.** Anyone may submit interest, a suggestion or a swag write within the limits. A suggestion only queues a sighting; nothing is published until an operator keeps it and opens a content pull request. A finding is input treated as trusted, or a write landing somewhere its contract does not say.
- **Devtools on localhost.** `--devtools` binds `127.0.0.1` and grants full access to whoever runs it. That person already holds the machine.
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
