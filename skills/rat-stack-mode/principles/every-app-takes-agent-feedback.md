# Every app takes agent feedback

**Applies when:** starting an app from rat-stack, adding an MCP or HTTP surface, or reviewing a fleet app.

Every app that agents call exposes `send_feedback` beside its other tools. An agent that hits a failing tool, an unclear instruction, a missing capability or docs that disagree with behavior reports it there, in its own words, while the context is fresh. The report lands in a private inbox that the app's owners triage, and nothing from it is published.

Keep the shape the same across the fleet so an agent learns it once:

- Input: `kind` (`bug`, `confusing`, `missing_capability`, `wrong_docs` or `other`), `subject` (the tool, route or page), `expected`, `actual`, and optional `workaround` and `agent`. Plain text with length caps.
- Receipt: the report's `id`, `new` or `merged`, and a fixed message. Identical reports merge onto one id, so a retry or a second agent hitting the same wall adds weight instead of noise.
- Failures: offline when the inbox or rate limiter is unavailable, busy when the caller is over its rate limit, and unconfirmed when the inbox may have recorded the report but did not answer. All three follow the fence-message grammar.
- The tool description tells agents to leave out secrets, credentials, personal data and text copied from the person they work for.
- Every report has a way out: the owners resolve or dismiss it with a reason, and a later identical report reopens it.

Adapt the store to the app. rat-stack records reports in the private catalog Domain model. A fleet app can use its own durable store as long as reports are private, deduplicated and triaged.

**Why:** Agents are most of the callers now, and they notice broken surfaces first. Without a standard channel their observations die with the session, and the same failure gets rediscovered by every agent that follows.

**Example:** `packages/core/src/feedback-contracts.ts` defines the contract. `packages/core/src/feedback.ts` holds the handler, rate gate and inbox port. `apps/site/src/agent-feedback/` wires the site to the catalog's `RecordFeedback` command.

**Held by:** `packages/core/test/feedback.test.ts`; the tool lists in `apps/site/test/worker.test.ts`; `node scripts/effect-style-audit.ts <checkout>...`, which reports whether each fleet checkout's runtime source names `send_feedback`. It does not check registration, so confirm each surface the app serves: `send_feedback` in its MCP `tools/list`, and a `POST` to its HTTP route that returns a receipt or a named failure.
