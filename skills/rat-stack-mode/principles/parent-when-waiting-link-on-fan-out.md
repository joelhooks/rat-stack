# Parent when the caller waits; link on push or fan-out

**Applies when:** starting background, batch, scheduled, or fan-out work, or choosing where a span sits in a trace.

Make work the caller awaits a child span. Start background, batch, and fan-out work as its own root with `root: true`. Link that root to the spans that caused it. Capture each cause with `Effect.option(Effect.currentSpan)` when it is recorded. Clear inherited request context before the background run starts.

**Why:** One fan-out under a single parent becomes one unreadable trace. Background work left under a request hangs off a request that ended long ago.

**Example:** The Effect Days 2026 workshop records each change's span, then flushes the batch under a root span linked to every cause ([`LiveUpdates.ts`](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/apps/workshop/src/server/LiveUpdates.ts#L233-L245), [record](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/apps/workshop/src/server/LiveUpdates.ts#L292-L307)). Its `detached` helper clears inherited annotations and links ([`Telemetry.ts`](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/apps/workshop/src/server/Telemetry.ts#L123-L131)). The slides give the rule as "parent when the caller waits, link on push or fan-out" ([slide](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/apps/slides/pages/telemetry/06-parent-or-link.md#L23), [background roots](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/apps/slides/pages/telemetry/04-background-own-root.md#L26)).

**rat-stack today:** `privateTracer` in `apps/site/src/observability.ts` drops every span link, so production traces keep the root but lose its links. Assert the shape with a recording tracer in tests.

**Held by:** review, and a recording-tracer test that asserts the root has no parent and its links equal the causes. No lint rule yet.

Read [trace operations where they mean something](/lore/trace-meaningful-operations).
