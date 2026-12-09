# Keep private data scoped at boundaries

**Applies when:** handling identities, credentials, logs, or analytics.

Carry only the data the next boundary needs. Redact credentials and remove sensitive fields before capture or publication.

**Why:** Logs and derived data can outlive the request that exposed them.

**Example:** `packages/database/src/hyperdrive-postgres.ts` wraps connection strings in `Redacted`. Request capture excludes bodies and sensitive query keys.

In telemetry, prefer redaction to disabling. Name server spans `METHOD /route/:template` and redact sensitive headers and params. Turn tracing off only where forwarding telemetry would create more of it. A templated, redacted span still shows latency and failure on the routes where incidents start; a disabled span shows nothing ([Effect Days 2026 workshop](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/apps/workshop/src/server/HttpTracing.ts#L17-L87), [naming](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/docs/agents/telemetry.md#L9-L18)).

**rat-stack today:** `privateHttpTracingLayer` in `apps/site/src/http-privacy.ts` disables tracing on private paths, and `privateTracer` discards span attributes. That is the current tradeoff: less leak risk, and no trace evidence on those routes.

**Held by:** `Redacted`; `packages/events/test/capture.test.ts`; `apps/site/test/http-privacy.test.ts`.
