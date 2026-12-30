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

- Supply the final Anthropic Messages usage object or the flat attributes of one successful `chat`, `generate_content` or `text_completion` inference. Send no prompts. Only `anthropic` spans are supported. The reported model must agree with the caller. `modelSource` records `response`, `request` or `caller`, in that order of preference. `unreadAttributes` lists unused span keys, never their values. Use `quoteTrace` below for traces and retries. Neither entry accepts partial streaming updates or raw OpenAI usage. The caller must establish that the usage is text-only. Missing modality information cannot prove that. Text and JSON output are supported. Positive audio or image counts, speech, unknown usage breakdowns and inconsistent counts are refused. A reported text breakdown must agree with its corresponding text-only total.
- Raw `iterations` can be absent, null or empty. Nonempty iterations can mix compaction and model usage. A non-null `fallback_credit` can change the charge. Both cases are refused. An unknown raw field is listed in `notReported` if null, otherwise the refusal names it.
- Choose `missingCache: "refuse"` unless you know missing or null cache counts mean zero. Only then use `"zero"`. The result repeats the policy and lists each substitution in `assumedZero`. Neither policy fills missing input or output.
- For positive writes supply an exact matching `write` rate by duration. A raw `cache_creation` split must sum to the write count and cannot have two positive durations. Without the split (including every span), provide a verified `writeDuration` of `"5m"` or `"1h"`. A conflicting duration fails. Check `durationSource` and `writeDuration` on the result. Zero writes need no rate.
- Rates are **picounits per token** (10⁻¹² of the named currency). Rates that do not fit whole picounits are refused, never rounded. Counts and rates are nonnegative safe integers. Multiplication and addition use `bigint`; `amount` is a decimal integer string for JSON, never rounded. Zero usage or explicit zero rates can yield zero. The selected `price` is returned. Use one currency and one entry per provider/model on a given day. Intervals are `[from, until)` calendar dates. The entire table must have valid nonoverlapping intervals, a three-letter uppercase currency and HTTP(S) source URLs. The caller verifies provenance, eligibility, contract discounts, context thresholds and whether the rates are exact in this unit. No interpolation, conversion or fallback.
- `notReported` lists absent or null `service_tier`, `speed`, `inference_geo` and `server_tool_use`. Absence is not evidence of standard pricing. Only reported `standard` tier and speed and `global` region are supported. Batch, priority, fast, other regions and unrecognized values are refused. Positive web searches, code execution and unknown tool counts are refused; Anthropic web fetches add no fee beyond tokens. This is a token quote, not an invoice.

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

With `prices` from the first example this costs 19 picounits, not 38. The result lists every delivery by span ID. The smallest ID for a completion is `billed`. A `duplicate` points to that ID in `of`. Identical redeliveries of nonbillable spans point to their first copy. All other nonbillable spans are `notBillable`. Neither results nor refusals include content attributes. `CallRefused` carries the original refusal in `call` and the affected ID in `spanIds`.

- Ordinary spans with no `gen_ai.` keys keep their place in the tree but add no cost. A `gen_ai.` key without a valid `gen_ai.operation.name` triggers `InvalidOperation`.
- Declare `complete: true` only after delivery settles. Conflicting copies, missing parents, cycles, no inference and mixed currencies all refuse. Failed and unfinished calls can cost money. A status never substitutes for final usage. Different response IDs on sibling retries mean distinct charges.
- The [aggregation guidance, lines 23–50](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/gen-ai/gen-ai-token-metrics.md#L23-L50) warns about agent totals and gateway layers. Only the three text operations above can add charges. We skip agent, workflow, runner, tool, planning and other known non-inference operations including `fetch_response` ([registry, lines 494–516](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/registry/attributes/gen-ai.md#L494-L516)). Unsupported inference types and unknown operations refuse.
- The [registry, line 57](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/registry/attributes/gen-ai.md#L57) identifies a completion by response ID. We group by provider and that ID. Layers must agree on model, normalized token buckets and write duration. An inference nested under another must match its response ID, even through intervening spans. A single inference needs no ID. With several, `missingResponse` defaults to `refuse`. Use `separate` only if each anonymous span is a distinct call, including from every identified call. `separateSpans` lists the affected IDs. A false assertion can bill one call twice.
- [Agent spans, lines 250–251](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/gen-ai/gen-ai-agent-spans.md#L250-L251) recommend input and output counts. **Inclusive nesting is our rule**, not a spec guarantee. Each `invoke_agent` checks each reported input, output, cache read or cache write total against distinct completions anywhere below it. Other usage fields refuse. `AgentMismatch.difference` shows the attribute and both exact counts. `agentTotals` defaults to `inclusive`. If a framework reports only direct calls, use `unchecked` only with independent evidence of complete delivery. Otherwise a lost retry can disappear from the price. An agent with usage and no descendant call still refuses. Both policies appear in the result. Neither waives conflicts, broken links or missing call usage.

The price table is indexed once. The graph walk is iterative. Subtrees merge the smaller completion set into the larger, so a deep chain does not rescan its descendants at every level.

## Source boundaries

Read 2026-12-29.

- OpenTelemetry semantic-conventions-genai **v0.1.0**: [inference attributes, lines 77–116](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/gen-ai/client-inference.md#L77-L116), including the “when available and non-zero” cache recommendation; [modality, cache and reasoning inclusion, lines 433–486](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/registry/attributes/gen-ai.md#L433-L486); [output types, lines 529–532](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/registry/attributes/gen-ai.md#L529-L532); [provider tier fields, lines 11–12](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/registry/attributes/openai.md#L11-L12).
- [Anthropic mapping, lines 189–200](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/gen-ai/anthropic.md#L189-L200) says `cache_write_input_tokens`. The API uses `cache_creation_input_tokens`, as does [the later correction, line 247](https://github.com/open-telemetry/semantic-conventions-genai/blob/56cac97c800e7b669d0328098cf036583083690d/docs/anthropic/registry/spans/refinement.anthropic.gen_ai.client.inference.md#L247). Neither the typo nor the old span `cache_creation` name is an alias.
- [Claude Messages API](https://platform.claude.com/docs/en/api/messages/create.md) documents the version, totals, durations, geography, thinking, tools, tier and speed. The [beta Messages reference](https://platform.claude.com/docs/en/api/beta/messages/create.md) also describes iterations and fallback credit. The example reports 2,051 writes but both durations are zero. `test/cost.test.ts` checks that refusal.
- [Claude pricing](https://platform.claude.com/docs/en/about-claude/pricing.md) covers duration, batch, region, speed, conditional code execution charges and web search versus fetch. Recheck these rules if the provider changes its terms.

## Remove the cartridge

Remove the caller’s dependency and `packages/genai-cost`. Drop the unmounted entry in `scripts/cartridge-seams.ts`, the trace and Lean readers in `scripts/turbo-inputs-source.ts`, the TraceCost entries in `SPEC.md` and corresponding counts in the ledger and site tests and the two package tasks in `turbo.json`. Refresh the lockfile. No app or resource needs a replacement.

## Evidence

[TraceCost](spec/TraceCost.spock) explores one call and an optional retry with unit usage. Both belong to an outer agent, the first also to an inner agent. The client can arrive twice and a gateway can report the first call with or without an ID. Delivery can stop at any subset, in any order. The safe model checks each real call separately, not just the sum. It assumes truthful caller declarations, and that loss leaves a missing parent or a discrepancy in an inclusive total. It cannot detect silent loss without a witness, a lying exporter, reused completion IDs or offsetting reporting errors. Four faulty policies and two false declarations must each yield a counterexample. The [TypeScript properties](test/trace.test.ts) generate up to 12 original calls and compare prices and billed identities after export. They test the implementation, not a formal correspondence proof.

These five proofs run in the package gate. Like Mailwatch’s proofs, they are outside the `SPEC.md` law ledger and the site’s theorem count.

`pnpm turbo run test --filter=@rat-stack/genai-cost --summarize` runs properties and the uncached `test:lean` task. Install Lean and Lake 4.37.0 on PATH or in `~/.local/lean-4.37.0/bin`. With neither installed locally the audit reports `not-checked`; CI requires both. The audit checks the five registered declarations, allows only `propext`, `Classical.choice` and `Quot.sound`, and rejects a negative control.

Lean proves conservation of accepted input counts, refusal when reads plus writes exceed inclusive input, agreement after converting raw to inclusive input, the exact naive overcharge, and the arithmetic identity that adding a sum to its terms doubles it. The last identity does not identify duplicate spans. The compiled oracle evaluates both interpretations and costs on generated natural numbers; TypeScript compares buckets, refusals and exact amounts. Provider semantics, caller assumptions, decoding, modifier policy, dates, rate selection and the TypeScript implementation are tested or supplied inputs, not proved by Lean.
