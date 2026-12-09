# Labels filter; ids trace

**Applies when:** adding a metric, a metric label, a span name, or a span attribute.

Use a metric label only for something you filter a dashboard by. Put one item's id on a span attribute. Name spans by template, `Owner.operation` or `METHOD /route/:template`, never with an id in the name. A counter exported from a Worker carries an `isolate` label, and its queries are reset-aware.

**Why:** Ids as labels explode cardinality. Isolate restarts make unlabelled Worker counters read flat or negative.

**Example:** The Effect Days 2026 workshop slides put it as "filter on a dashboard = metric label, look up one item = span attribute" ([slide](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/apps/slides/pages/telemetry/10-labels-vs-attributes.md#L26)). Its helpers add the `isolate` label to every metric update ([`Telemetry.ts`](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/apps/workshop/src/server/Telemetry.ts#L133-L160)), and its dashboard queries tolerate resets ([dashboard](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/telemetry/grafana/dashboards/workshop.json#L60), [second panel](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/telemetry/grafana/dashboards/workshop.json#L158)). Its span naming table lists both name shapes ([naming](https://github.com/Effect-TS/effect-days-2026-workshop/blob/cb92574c/docs/agents/telemetry.md#L9-L18)).

**rat-stack today:** rat-stack exports no Effect metrics. Apply this rule when the first one lands.

**Held by:** review; a recording-tracer test that span names contain no ids.
