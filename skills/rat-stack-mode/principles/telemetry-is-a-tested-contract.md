# Telemetry is a tested contract

**Applies when:** adding or changing a span, a diagnostic attribute, or a refusal path that an agent or operator reads from traces.

Test telemetry with a recording Tracer. Assert span names, which use route templates and never raw ids. Assert the exact sequence of diagnostic reasons, such as missing, malformed, invalid, ok, expired. Assert that a refused operation fails its span. Assert that no secret or personal value appears in any attribute value.

**Why:** A diagnostic an agent relies on becomes a test failure when someone drops it. Otherwise the gap shows up during an incident.

**Example:** The Effect Days 2026 workshop records every span in its test harness ([`TestApp.ts`](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/apps/workshop/test/TestApp.ts#L280-L288)). Its tests check templated names, reason sequences, a failed refusal span, and an attribute sweep for the facilitator email ([`Telemetry.test.ts`](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/apps/workshop/test/Telemetry.test.ts#L26-L56), [refusal](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/apps/workshop/test/Telemetry.test.ts#L138-L142), [sweep](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/apps/workshop/test/Telemetry.test.ts#L166-L172), [reasons](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/apps/workshop/test/Telemetry.test.ts#L175-L291)). In rat-stack, `apps/web/test/tracing.test.ts` records spans and asserts that the private tracer keeps no attributes, events, or links.

**Held by:** `apps/web/test/tracing.test.ts`; `apps/site/test/http-privacy.test.ts`; review for new diagnostics without a test.

Read [tests through supplied services](/lore/tests-that-earn-their-place).
