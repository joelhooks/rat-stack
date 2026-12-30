# Price a text inference or a whole trace

`gen_ai_cost` answers one question: what do these four token counts cost at the rates I supplied? `quote` returns an Effect `Result`; the `genAiCost` capability raises the same `CostRefused` in its failure channel. `reason` is machine-readable. No network, built-in prices, storage or app mount. No principal gains a CLI, HTTP, MCP, RPC, Code Mode or WebMCP entry here.

This synthetic example costs **19 picounits**: one fresh token at 10 and nine reads at 1. Treating all ten as fresh and adding the reads would charge 109.

```ts
import { quote } from "@rat-stack/genai-cost";

const bill = quote({
  format: "gen_ai",
  version: "v0.1.0",
  provider: "anthropic",
  model: "mock-alto",
  date: "2026-06-01",
  missingCache: "refuse",
  usage: {
    "gen_ai.operation.name": "chat",
    "gen_ai.provider.name": "anthropic",
    "gen_ai.request.model": "mock-alto",
    "gen_ai.usage.input_tokens": 10,
    "gen_ai.usage.cache_read.input_tokens": 9,
    "gen_ai.usage.cache_write.input_tokens": 0,
    "gen_ai.usage.output_tokens": 0,
  },
  prices: [
    {
      provider: "anthropic",
      model: "mock-alto",
      currency: "USD",
      source: "https://example.org/mock",
      from: "2026-01-01",
      until: "2027-01-01",
      threshold: null,
      fresh: 10,
      read: 1,
      output: 50,
      write: { "5m": 12, "1h": 20 },
    },
  ],
});
```

With `format: "anthropic"` and `version: "2026-10-21"`, the equivalent `usage` is `{ input_tokens: 1, cache_read_input_tokens: 9, cache_creation_input_tokens: 0, output_tokens: 0 }`. The raw input count **excludes** both caches. The span **includes** both. If an exporter leaves cached tokens out of its input total and that total still covers the cache counts, the quote will be too low. The counts alone cannot reveal this mistake. Never add a reasoning or thinking subset to output again.

## What the caller must know

- Supply final Anthropic Messages or OpenAI usage, or the flat attributes of one successful `chat`, `generate_content` or `text_completion` inference. Send no prompts. Only `anthropic` and `openai` spans are supported, including in the same trace. The reported model must agree with the caller. `modelSource` records `response`, `request` or `caller`, in that order of preference. `unreadAttributes` lists unused span keys, never their values. Use `quoteTrace` below for traces and retries. Neither entry accepts partial streaming updates. The caller must establish that the usage is text-only. Missing modality information cannot prove that. Text and JSON output are supported. Positive audio or image counts, speech, unknown usage breakdowns and inconsistent counts are refused. Text breakdowns must agree with the text-only totals, subject to the Chat exception below.
- Raw `iterations` can be absent, null or empty. Nonempty iterations can mix compaction and model usage. A non-null `fallback_credit` can change the charge. Both cases are refused. An unknown raw field is listed in `notReported` if null, otherwise the refusal names it.
- Choose `missingCache: "refuse"` unless you know missing or null cache counts mean zero. Only then use `"zero"`. The result repeats the policy and lists each substitution in `assumedZero`. Neither policy fills missing input or output.
- For positive writes supply an exact matching `write` rate by duration unless the selected OpenAI price says `write: "fresh"`. A raw `cache_creation` or `cache_write_tokens_details` split must sum to the write count. Two positive durations return both counts and durations in `writeSplit`, `durationSource: "usage"` and `writeDuration: null`. A span cannot report a mixed 30-minute and 12-hour write. Use raw Responses usage for mixed writes. Without a split and with duration-specific prices, provide a verified `writeDuration`: `5m` or `1h` for Anthropic, `30m` or `12h` for OpenAI. A conflicting duration fails. Zero writes need no rate.
- State `threshold: null` for flat prices or supply e.g. `threshold: { above: 100000, long: { fresh: 50, read: 5, write: { "5m": 60, "1h": 100 }, output: 250 } }` (synthetic rates). Each request uses the base rates (`rateSet: "short"`) through the boundary. Above it, **all** tokens use the second set (`"long"`). Count fresh, reads and writes together, never output or another call. No missing long rate falls back to a short rate. See Claude pricing lines 38–39 and 235 (Haiku 5.5), OpenAI pricing line 7 (272,000 for models with Long rates), read 2026-12-30.
- Rates are **picounits per token** (10⁻¹² of the named currency). Rates that do not fit whole picounits are refused, never rounded. Counts and rates are nonnegative safe integers. Multiplication and addition use `bigint`; `amount` is a decimal integer string for JSON, never rounded. Zero usage or explicit zero rates can yield zero. The selected `price` is returned. Use one currency and one entry per provider/model on a given day. Intervals are `[from, until)` calendar dates. The entire table must have valid nonoverlapping intervals, a three-letter uppercase currency and HTTP(S) source URLs. The caller verifies provenance, eligibility, contract discounts, context thresholds and whether the rates are exact in this unit. No interpolation, conversion or fallback.
- For Anthropic, `notReported` lists absent or null `service_tier`, `speed`, `inference_geo` and `server_tool_use`. Absence is not evidence of standard pricing. Only reported `standard` tier and speed and `global` region are supported. Batch, priority, fast, other regions and unrecognized values are refused. Positive web searches, code execution and unknown tool counts are refused; Anthropic web fetches add no fee beyond tokens. This is a token quote, not an invoice.

## OpenAI text usage

Set `provider: "openai"`, `version: "7.82.1"` (the SDK shape, not a model version) and `format: "responses"` or `"chat_completions"`. Pass the final usage object, not the whole response. Copy the response’s `service_tier` into `usage` if available. Only `"default"` is standard. On a `gen_ai` span use version `v0.1.0`: the actual `openai.response.service_tier` wins over any request. If it is missing or null, we list `service_tier` in `notReported` and refuse a requested tier other than `auto` or `default`.

- Both APIs include cached tokens in input. Subtract reads and writes before charging fresh input. A write replaces the normal input price. Set e.g. `write: { "30m": 14, "12h": 31 }` (synthetic), or explicitly `write: "fresh"` for models without a write premium, including those before GPT-5.6. The caller verifies the model’s policy. No premium does **not** mean free. With `write: "fresh"` the selected input rate covers every written token. No duration is required. `writeDuration` is null even if a valid duration was supplied. A reported split still has to add up and appears in `writeSplit`.
- Responses reports `input_tokens_details.cached_tokens` and `cache_write_tokens`, optionally with `cache_write_tokens_details: { ttl_30m_tokens, ttl_12h_tokens }`. Chat reports the counts under `prompt_tokens_details`. Its write count is “unadjusted”; no rule here explains excess counts. Reads plus writes above input refuse. Only Responses documents 12-hour writes. Chat refuses them. A span can specify `openai.api.type` as `responses` or `chat_completions`; any other value refuses. If omitted, the caller verifies the duration.
- Raw `total_tokens` must equal input plus output. Reasoning and accepted and rejected predictions are already in output. `needs_source`: `completions.ts` 159–188 does not say whether Chat `text_tokens` includes reasoning and rejected predictions. Accept either the whole output or the remainder after subtracting both. Other counts refuse. Only the output total affects the amount. Unknown raw fields, including nested fields, refuse by name unless null, when their names appear in `notReported`.
- Usage cannot establish background discounts, regional processing, FedRAMP or private inference premiums, web or file search, or containers. All seven appear in `notReported`. Check them separately. Never treat the result as an invoice.

## Price one complete trace

`quoteTrace` returns a `Result`. The unmounted `gen_ai_trace_cost` capability (`genAiTraceCost`) raises the same `TraceRefused` on failure. No app, principal or surface gets access. The input is a projection, not an OTLP dump. Group by trace first. Put the ID once on the envelope and supply only flat attributes (scalars or arrays of scalars). Keep prompts and answers out. A span has `spanId`, optional `parentId`, `attributes` and optionally `model`, `writeDuration` and `status` (`ok`, `failed` or `unfinished`). A missing parent field means a root, not a broken link. All calls must share a pricing day.

```ts
import { quoteTrace } from "@rat-stack/genai-cost";

const attributes = {
  "gen_ai.operation.name": "chat",
  "gen_ai.provider.name": "anthropic",
  "gen_ai.request.model": "mock-alto",
  "gen_ai.response.id": "completion-1",
  "gen_ai.usage.input_tokens": 10,
  "gen_ai.usage.output_tokens": 0,
  "gen_ai.usage.cache_read.input_tokens": 9,
  "gen_ai.usage.cache_write.input_tokens": 0,
};

const trace = quoteTrace({
  traceId: "one",
  complete: true,
  date: "2026-06-01",
  version: "v0.1.0",
  missingCache: "refuse",
  prices,
  spans: [
    { spanId: "gateway", parentId: "client", attributes },
    { spanId: "client", attributes },
  ],
});
```

With `prices` from the first example this costs 19 picounits, not 38. The result lists every delivery by span ID. The smallest ID for a completion is `billed`. A `duplicate` points to that ID in `of`. Identical redeliveries of nonbillable spans point to their first copy. All other nonbillable spans are `notBillable`. Billed rows retain `rateSet`, `unreadAttributes` (names only), `notReported`, `modelSource` and `durationSource` from `quote`. No prompt or answer values leave the function. `CallRefused` carries the original refusal in `call` and the affected ID in `spanIds`.

- Ordinary spans keep their place in the tree but add no cost. Without an operation, the only GenAI keys we allow are [conversation ID, lines 112–128](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/registry/attributes/gen-ai.md#L112-L128) and [prompt name, line 36](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/registry/attributes/gen-ai.md#L36). This metadata exception is our policy. Other GenAI keys without a valid operation trigger `InvalidOperation`. An unsupported name triggers `UnknownOperation`.
- Declare `complete: true` only after delivery settles and you know every model call made has a span. Conflicting copies, missing parents, cycles, no billable calls and mixed currencies refuse. Failed attempts with final usage count. An open web request or cancelled tool without usage does not block pricing. An unfinished stream may have partial counts, so it refuses even with usage.
- For a known free retry, supply `uncharged: ["attempt-1"]` with the actual span ID. List only an inference with no usage (including a dropped, unfinished attempt) or a usage-free agent without descendant calls. A free attempt counts as a call with zero tokens under its agent. A summary reporting nonzero usage still needs a billed descendant, even with `agentTotals: "unchecked"`. Unknown IDs, even partial usage, a billed copy of the same response or a listed agent with calls refuse. The result marks the first delivery `uncharged`. A false declaration can hide a charge. If all calls are free the result is `NoCalls`, not a zero quote.
- The [aggregation guidance, lines 23–50](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/gen-ai/gen-ai-token-metrics.md#L23-L50) warns about agent totals and gateway layers. Only the three text operations above can add charges. We skip agent, workflow, runner, tool, planning and other known non-inference operations including `fetch_response` ([registry, lines 494–516](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/registry/attributes/gen-ai.md#L494-L516)). Unsupported inference types and unknown operations refuse.
- The [registry, line 57](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/registry/attributes/gen-ai.md#L57) identifies a completion by response ID. We group by that ID. **Every layer must agree on `gen_ai.provider.name` for one response ID.** A proxy can report a different vendor (registry lines 243–246). We refuse this ambiguity before looking up prices, even for siblings and attempts listed as `uncharged`. Layers must agree on model, normalized token buckets and write duration. An inference nested under another must match its response ID, even through intervening spans. A single inference needs no ID. With several, `missingResponse` defaults to `refuse`. Use `separate` only if each anonymous span is a distinct call, including from every identified call. `separateSpans` lists the affected IDs. A false assertion can bill one call twice. **Every layer must report the same response ID.** Different IDs on sibling spans mean separate charges, as with retries. A gateway that issues its own ID beside the client span can bill one call twice. Without an independent check the code cannot tell.
- [Agent spans, lines 250–251](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/gen-ai/gen-ai-agent-spans.md#L250-L251) recommend input and output counts. **Inclusive nesting is our rule**, not a spec guarantee. Every `invoke_agent` needs a call below it even when it reports no usage, unless explicitly exempted. [The agent convention, lines 188–199](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/gen-ai/gen-ai-agent-spans.md#L188-L199) assigns model-driven control flow to this operation. Every nonbillable span reporting usage except `fetch_response` also needs descendant calls. Each summary checks each reported input, output, cache read or cache write total against distinct completions anywhere below it. Other usage fields refuse. `AgentMismatch.difference` shows the attribute and both exact counts. `agentTotals` defaults to `inclusive`. If a framework reports only direct calls, use `unchecked` only with independent evidence of complete delivery. Otherwise a lost retry can disappear from the price. Neither totals nor ID policy waives conflicts or broken links.

Also refused: one layer missing usage when another reports it, an alias against a dated model name, and [multiple server-side calls below one client inference, lines 58–60](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/gen-ai/client-inference.md#L58-L60) with different IDs. Agent reasoning and text subtotals refuse under the default inclusive check.

The price table is indexed once. The graph walk is iterative. Subtrees merge the smaller completion set into the larger, so a deep chain does not rescan its descendants at every level.

## Source boundaries

OpenAI sources read 2026-12-30. Line numbers for the guides refer to the text extracts; SDK lines refer to openai-node 7.82.1 at `bad04b40315e0c387335a8749224e4f3243eeaa7`.

- `responses.ts` 12545–12618: totals, reads, writes, split and reasoning. Lines 1860–1888: requested versus actual tier. `completions.ts` 128–217: total, prompt counts, modalities and completion breakdown. Accepted predictions appear in the completion (161–164); rejected ones still count toward billing (177–182).
- `openai-prompt-caching.txt` 13, 38–63 and 75–87: replacement rates, hidden-token example, model generations and Responses-only 12h. `openai-pricing.txt` 7, 13–19 and 72–83: whole-request rates, discounts, premiums and tools. `openai-responses-get.txt` 62–77: 75 input, 1,186 output including 1,024 reasoning.
- OpenTelemetry semantic-conventions-genai v0.1.0 `openai.md` 31–44, 71–72, 87–101 and 212–232: provider, tiers, API type and included token subsets.

Anthropic and common span sources read 2026-12-29 unless noted above.

- OpenTelemetry semantic-conventions-genai **v0.1.0**: [inference attributes, lines 77–116](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/gen-ai/client-inference.md#L77-L116), including the “when available and non-zero” cache recommendation; [modality, cache and reasoning inclusion, lines 433–486](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/registry/attributes/gen-ai.md#L433-L486); [output types, lines 529–532](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/registry/attributes/gen-ai.md#L529-L532); [provider tier fields, lines 11–12](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/registry/attributes/openai.md#L11-L12).
- [Anthropic mapping, lines 189–200](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/gen-ai/anthropic.md#L189-L200) says `cache_write_input_tokens`. The API uses `cache_creation_input_tokens`, as does [the later correction, line 247](https://github.com/open-telemetry/semantic-conventions-genai/blob/56cac97c800e7b669d0328098cf036583083690d/docs/anthropic/registry/spans/refinement.anthropic.gen_ai.client.inference.md#L247). Neither the typo nor the old span `cache_creation` name is an alias.
- [Claude Messages API](https://platform.claude.com/docs/en/api/messages/create.md) documents the version, totals, durations, geography, thinking, tools, tier and speed. The [beta Messages reference](https://platform.claude.com/docs/en/api/beta/messages/create.md) also describes iterations and fallback credit. The example reports 2,051 writes but both durations are zero. `test/cost.test.ts` checks that refusal.
- The coding session example in `anthropic-pricing.md` 466–485 costs $0.50 in tokens, or $0.348 with reads. Both tests exclude the separate $0.08 runtime fee.
- [Claude pricing](https://platform.claude.com/docs/en/about-claude/pricing.md) covers duration, batch, region, speed, conditional code execution charges and web search versus fetch. Recheck these rules if the provider changes its terms.

## Remove the cartridge

Remove the caller’s dependency and `packages/genai-cost`. Drop the unmounted entry in `scripts/cartridge-seams.ts`, the trace and Lean readers in `scripts/turbo-inputs-source.ts`, the TraceCost entries in `SPEC.md` and corresponding counts in the ledger and site tests and the two package tasks in `turbo.json`. Refresh the lockfile. No app or resource needs a replacement.

## Evidence

[TraceCost](spec/TraceCost.spock) explored 6,600 states at depth 15. An outer agent encloses one unit call in an inner agent and an optional retry. Agent totals may be absent. The first client can arrive twice. A sibling or nested gateway may omit the ID or report two units instead of one. A nested gateway can rewrite the ID. The exporter can deliver out of order or lose spans. The model checks call identities and total price separately. Seven weakened rules and two false declarations each produce a counterexample.

The model assumes loss leaves a missing parent, empty agent or discrepancy in an inclusive total. It cannot detect silent loss without a witness, reused IDs, sibling ID rewrites or offsetting errors. The [TypeScript tests](test/trace.test.ts) cover the actual schema, exemptions, statuses, rates and metadata. Generated cases vary up to 12 original calls, layer conflicts, missing IDs and malformed observations. They do not prove correspondence with Spock.

These five proofs run in the package gate. Like Mailwatch’s proofs, they are outside the `SPEC.md` law ledger and the site’s theorem count.

`pnpm turbo run test --filter=@rat-stack/genai-cost --summarize` runs properties and the uncached `test:lean` task. Install Lean and Lake 4.37.0 on PATH or in `~/.local/lean-4.37.0/bin`. With neither installed locally the audit reports `not-checked`; CI requires both. The audit checks the five registered declarations, allows only `propext`, `Classical.choice` and `Quot.sound`, and rejects a negative control.

Lean proves conservation of accepted input counts, refusal when reads plus writes exceed inclusive input, agreement after converting raw to inclusive input, the exact naive overcharge, and the arithmetic identity that adding a sum to its terms doubles it. The last identity does not identify duplicate spans. The compiled oracle evaluates both interpretations and costs on generated natural numbers; TypeScript compares buckets, refusals and exact amounts. Provider semantics, caller assumptions, decoding, modifier policy, dates, rate selection and the TypeScript implementation are tested or supplied inputs, not proved by Lean.

Thresholds and mixed write splits are tested by properties, not proved by Lean. The Lean oracle runs neither.
