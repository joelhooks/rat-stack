import { Predicate, Record, Result, Schema } from "effect";

import { quoteAt, ratesOn } from "./quote.js";
import { CostRefused, Count, malformed, Quote, Request } from "./schemas.js";
import type { Input } from "./schemas.js";
import { isInference, unsupportedProvider } from "./usage.js";

const id = Schema.NonEmptyString.check(Schema.isTrimmed());

const scalar = Schema.Union([
  Schema.String,
  Schema.Finite,
  Schema.Boolean,
  Schema.Null,
]);

const Span = Schema.Struct({
  spanId: id,
  parentId: Schema.optionalKey(id),
  status: Schema.optionalKey(Schema.Literals(["failed", "unfinished", "ok"])),
  model: Schema.optionalKey(id),
  writeDuration: Request.fields.writeDuration,
  attributes: Schema.Record(
    Schema.String,
    Schema.Union([scalar, Schema.Array(scalar)])
  ),
});

type Observation = typeof Span.Type;

const ResponsePolicy = Schema.Literals(["refuse", "separate"]);

const AgentPolicy = Schema.Literals(["inclusive", "unchecked"]);

export const TraceRequest = Schema.Struct({
  traceId: id,
  complete: Schema.Boolean,
  spans: Schema.Array(Span),
  date: Request.fields.date,
  prices: Request.fields.prices,
  version: Request.fields.version,
  missingCache: Request.fields.missingCache,
  missingResponse: Schema.optionalKey(ResponsePolicy),
  agentTotals: Schema.optionalKey(AgentPolicy),
  uncharged: Schema.optionalKey(Schema.Array(id)),
});

type Trace = typeof TraceRequest.Type;

const Disposition = Schema.Union([
  Schema.Struct({
    spanId: id,
    kind: Schema.Literal("billed"),
    amount: Quote.fields.amount,
    rateSet: Quote.fields.rateSet,
    buckets: Quote.fields.buckets,
    assumedZero: Quote.fields.assumedZero,
    unreadAttributes: Quote.fields.unreadAttributes,
    notReported: Quote.fields.notReported,
    modelSource: Quote.fields.modelSource,
    durationSource: Quote.fields.durationSource,
  }),
  Schema.Struct({ spanId: id, kind: Schema.Literal("duplicate"), of: id }),
  Schema.Struct({ spanId: id, kind: Schema.Literal("notBillable") }),
  Schema.Struct({ spanId: id, kind: Schema.Literal("uncharged") }),
]);

export const TraceQuote = Schema.Struct({
  amount: Quote.fields.amount,
  currency: Quote.fields.currency,
  unit: Quote.fields.unit,
  spans: Schema.Array(Disposition),
  missingCache: Request.fields.missingCache,
  missingResponse: ResponsePolicy,
  separateSpans: Schema.Array(id),
  agentTotals: AgentPolicy,
});

const messages = {
  InvalidTrace: [
    "The trace or a span is malformed",
    "check the named field against `TraceRequest`",
  ],
  IncompleteTrace: [
    "More spans may still arrive",
    "wait for delivery to settle before setting `complete`",
  ],
  SpanConflict: [
    "One span ID has different contents",
    "reconcile the conflicting copies of `spanId`",
  ],
  MissingParent: [
    "A parent is absent",
    "include every span referenced by `parentId`",
  ],
  Cycle: [
    "The parent links contain a cycle",
    "repair the cycle in `parentId` links",
  ],
  MissingResponse: [
    "Several observations could describe one completion",
    "supply `gen_ai.response.id` or verify the calls are separate",
  ],
  UnknownOperation: [
    "Unsupported operation",
    "supply a supported `gen_ai.operation.name`",
  ],
  InvalidUncharged: [
    "The exemption is not a usage-free inference or a usage-free agent without calls",
    "remove the conflicting ID from `uncharged`",
  ],
  Unfinished: [
    "An unfinished span may report partial usage",
    "supply final usage and update `status`, or list a call known to be free in `uncharged`",
  ],
  InvalidOperation: [
    "A GenAI span lacks a valid operation name",
    "supply a nonempty `gen_ai.operation.name`",
  ],
  InvalidResponse: [
    "A response ID is malformed",
    "supply a nonempty `gen_ai.response.id`",
  ],
  AmbiguousNesting: [
    "Nested inferences do not identify the same completion",
    "verify the parent links and `gen_ai.response.id` on both layers",
  ],
  ProviderConflict: [
    "Two layers name different vendors for one response",
    "correct `gen_ai.provider.name` across layers",
  ],
  UsageConflict: [
    "Layers disagree on usage or pricing",
    "reconcile `gen_ai.usage` and the model on both layers",
  ],
  MissingUsage: [
    "An inference lacks final usage and may have been charged",
    "supply final `gen_ai.usage` counts or list a call known to be free in `uncharged`",
  ],
  NoCalls: [
    "There are no billable calls, either none were reported or all were declared uncharged",
    "include the underlying `chat`, `generate_content` or `text_completion` calls",
  ],
  AgentWithoutCalls: [
    "An agent or usage summary lacks calls to account for its usage",
    "include the billed calls in `spans` or list a usage-free agent in `uncharged`",
  ],
  InvalidAgentUsage: [
    "Agent usage is not a supported token count",
    "report only whole `gen_ai.usage` input, output and cache totals",
  ],
  AgentMismatch: [
    "The reported and descendant token counts differ",
    "check `difference` against the complete descendant calls",
  ],
  MixedCurrencies: [
    "The table prices calls in different currencies",
    "use rates in one `currency`",
  ],
  CallRefused: [
    "An inference could not be priced",
    "check the attached `call` refusal",
  ],
} as const;

const Difference = Schema.Struct({
  attribute: Schema.String,
  reported: Schema.String,
  descendants: Schema.String,
});

export class TraceRefused extends Schema.TaggedError<
  TraceRefused,
  { readonly brand: unique symbol }
>()("TraceRefused", {
  reason: Schema.Literals(Record.keys(messages)),
  message: Schema.String,
  spanIds: Schema.Array(id),
  call: Schema.optionalKey(CostRefused),
  difference: Schema.optionalKey(Difference),
}) {}

const refuse = (
  reason: keyof typeof messages,
  spanIds: readonly string[] = [],
  details: { difference?: typeof Difference.Type } = {},
  why: string = messages[reason][0]
) =>
  Result.fail(
    new TraceRefused({
      reason,
      spanIds,
      ...details,
      message: `Trace refused (${reason}). ${why}. Fix: ${messages[reason][1]}.`,
    })
  );

const decode = Schema.decodeUnknownResult(TraceRequest, {
  onExcessProperty: "error",
});

const validId = Schema.is(id);

const operation = (span: Observation) =>
  span.attributes["gen_ai.operation.name"];

const response = (span: Observation) => span.attributes["gen_ai.response.id"];

const inference = (span: Observation) => {
  const name = operation(span);

  return validId(name) && isInference(name);
};

const fingerprint = ({ attributes, ...fields }: Observation) =>
  JSON.stringify([
    fields,
    Object.keys(attributes)
      .toSorted()
      .map((key) => [key, attributes[key]]),
  ]);

const order = (a: Observation, b: Observation) =>
  a.spanId < b.spanId ? -1 : Number(a.spanId > b.spanId);

const forest = (trace: Trace) =>
  Result.gen(function* indexSpans() {
    const sorted = trace.spans.toSorted(order);
    const unique = new Map<string, Observation>();
    const fingerprints = new Map<string, string>();

    for (const span of sorted) {
      const key = fingerprint(span);
      const prior = fingerprints.get(span.spanId);

      if (prior !== undefined && prior !== key) {
        return yield* refuse("SpanConflict", [span.spanId]);
      }

      fingerprints.set(span.spanId, key);
      unique.set(span.spanId, span);
    }

    const children = new Map<string, Observation[]>();
    const queue: Observation[] = [];

    for (const span of unique.values()) {
      if (span.parentId === undefined) {
        queue.push(span);
      } else {
        if (!unique.has(span.parentId)) {
          return yield* refuse("MissingParent", [span.spanId, span.parentId]);
        }

        const siblings = children.get(span.parentId) ?? [];
        siblings.push(span);
        children.set(span.parentId, siblings);
      }
    }

    const ancestors = new Map<string, Observation>();

    for (const span of queue) {
      const ancestor = ancestors.get(span.spanId);
      const current = inference(span);

      if (
        current &&
        ancestor &&
        (!validId(response(span)) || response(span) !== response(ancestor))
      ) {
        return yield* refuse("AmbiguousNesting", [
          ancestor.spanId,
          span.spanId,
        ]);
      }

      const nearest = current ? span : ancestor;

      for (const child of children.get(span.spanId) ?? []) {
        if (nearest) {
          ancestors.set(child.spanId, nearest);
        }

        queue.push(child);
      }
    }

    if (queue.length !== unique.size) {
      return yield* refuse("Cycle");
    }

    return { sorted, queue, unique: [...unique.values()] };
  });

const skip = new Set([
  "invoke_agent",
  "invoke_workflow",
  "invoke_runner",
  "execute_tool",
  "plan",
  "fetch_response",
  "create_agent",
  "retrieval",
  "create_memory",
  "create_memory_store",
  "delete_memory",
  "delete_memory_store",
  "search_memory",
  "update_memory",
  "upsert_memory",
  "user_speech",
]);

const priceCall = (
  trace: Trace,
  span: Observation,
  rates: ReturnType<typeof ratesOn>
) =>
  Result.gen(function* priceOne() {
    const { spanId, attributes } = span;

    if (
      inference(span) &&
      (Predicate.isNullish(attributes["gen_ai.usage.input_tokens"]) ||
        Predicate.isNullish(attributes["gen_ai.usage.output_tokens"]))
    ) {
      return yield* refuse("MissingUsage", [spanId]);
    }

    const model =
      span.model ??
      attributes["gen_ai.response.model"] ??
      attributes["gen_ai.request.model"];

    const provider = attributes["gen_ai.provider.name"];

    const failed = (call: CostRefused) =>
      new TraceRefused({
        reason: "CallRefused",
        spanIds: [spanId],
        call,
        message: call.message,
      });

    if (!validId(provider)) {
      return yield* Result.mapError(unsupportedProvider(), failed);
    }

    const request: Input = {
      format: "gen_ai",
      provider,
      model: validId(model) ? model : "",
      date: trace.date,
      prices: [],
      version: trace.version,
      missingCache: trace.missingCache,
      usage: Object.fromEntries(
        Object.keys(attributes)
          .toSorted()
          .map((key) => [key, attributes[key]])
      ),
    };

    return yield* Result.mapError(
      quoteAt(
        span.writeDuration === undefined
          ? request
          : { ...request, writeDuration: span.writeDuration },
        rates
      ),
      failed
    );
  });

const count = Schema.is(Count);

const sameCharge = (
  first: typeof Quote.Type | undefined,
  bill: typeof Quote.Type
) =>
  first !== undefined &&
  first.price.model === bill.price.model &&
  first.writeDuration === bill.writeDuration &&
  first.buckets.fresh === bill.buckets.fresh &&
  first.buckets.read === bill.buckets.read &&
  first.buckets.write === bill.buckets.write &&
  first.buckets.output === bill.buckets.output;

const hasUsage = (span: Observation) =>
  Object.keys(span.attributes).some((key) => key.startsWith("gen_ai.usage."));

const needsQuote = (span: Observation) => {
  const name = operation(span);

  if (validId(name)) {
    if (!skip.has(name) && !isInference(name)) {
      const label = JSON.stringify(name.slice(0, 80)).replaceAll(
        "Fix:",
        "Fix\\u003a"
      );

      return refuse(
        "UnknownOperation",
        [span.spanId],
        {},
        `Unsupported operation ${label}`
      );
    }

    return Result.succeed(!skip.has(name));
  }

  return Object.keys(span.attributes).some(
    (key) =>
      key.startsWith("gen_ai.") &&
      key !== "gen_ai.conversation.id" &&
      key !== "gen_ai.prompt.name"
  )
    ? refuse("InvalidOperation", [span.spanId])
    : Result.succeed(false);
};

const validateExemptions = (trace: Trace, spans: readonly Observation[]) =>
  Result.gen(function* exemptions() {
    const uncharged = new Set(trace.uncharged);
    const remaining = new Set(uncharged);
    const exemptResponses = new Map<string, string>();

    for (const span of spans) {
      const listed = uncharged.has(span.spanId);
      const usage = hasUsage(span);
      const call = inference(span);

      if (
        span.status === "unfinished" &&
        (usage || operation(span) === "invoke_agent" || (call && !listed))
      ) {
        return yield* refuse("Unfinished", [span.spanId]);
      }

      if (!listed) {
        continue;
      }

      remaining.delete(span.spanId);

      if (usage || (!call && operation(span) !== "invoke_agent")) {
        return yield* refuse("InvalidUncharged", [span.spanId]);
      }

      const rid = response(span);

      if (call && rid !== undefined) {
        if (!validId(rid)) {
          return yield* refuse("InvalidResponse", [span.spanId]);
        }

        exemptResponses.set(rid, span.spanId);
      }
    }

    if (remaining.size) {
      return yield* refuse("InvalidUncharged", [...remaining].toSorted());
    }

    for (const span of spans) {
      const rid = response(span);

      const listed = validId(rid) ? exemptResponses.get(rid) : undefined;

      if (
        listed !== undefined &&
        inference(span) &&
        !uncharged.has(span.spanId)
      ) {
        return yield* refuse("InvalidUncharged", [listed, span.spanId]);
      }
    }

    return uncharged;
  });

const checkProviders = (spans: readonly Observation[]) => {
  const seen = new Map<string, Observation>();

  for (const span of spans) {
    const rid = response(span);
    const provider = span.attributes["gen_ai.provider.name"];

    if (!validId(rid) || !validId(provider)) {
      continue;
    }

    const first = seen.get(rid);

    if (first && first.attributes["gen_ai.provider.name"] !== provider) {
      return refuse("ProviderConflict", [first.spanId, span.spanId]);
    }

    seen.set(rid, span);
  }

  return Result.succeed(null);
};

const priceCalls = (trace: Trace, spans: readonly Observation[]) =>
  Result.gen(function* reconcile() {
    yield* checkProviders(spans);
    const rates = ratesOn(trace);
    const uncharged = yield* validateExemptions(trace, spans);
    const calls = new Map<string, typeof Quote.Type>();
    const owners = new Map<string, string>();
    const responses = new Map<string, string>();
    const reasoning = new Map<string, { spanId: string; tokens: number }>();
    const missing: string[] = [];
    let amount = 0n;
    let currency: string | undefined;

    for (const span of spans) {
      const { spanId } = span;
      const billable = yield* needsQuote(span);

      if (!billable || uncharged.has(spanId)) {
        continue;
      }

      const bill = yield* priceCall(trace, span, rates);
      const rid = response(span);

      if (rid !== undefined && !validId(rid)) {
        return yield* refuse("InvalidResponse", [spanId]);
      }

      if (rid === undefined) {
        missing.push(spanId);
      }

      const owner = rid === undefined ? undefined : responses.get(rid);
      const canonical = owner ?? spanId;
      owners.set(spanId, canonical);
      const subset = span.attributes["gen_ai.usage.reasoning.output_tokens"];

      if (count(subset)) {
        const previous = reasoning.get(canonical);

        if (previous && previous.tokens !== subset) {
          return yield* refuse("UsageConflict", [previous.spanId, spanId]);
        }

        reasoning.set(canonical, { spanId, tokens: subset });
      }

      if (owner === undefined) {
        if (currency !== undefined && currency !== bill.currency) {
          return yield* refuse("MixedCurrencies", [spanId]);
        }

        ({ currency } = bill);

        if (rid !== undefined) {
          responses.set(rid, spanId);
        }

        calls.set(spanId, bill);
        amount += BigInt(bill.amount);
      } else if (!sameCharge(calls.get(owner), bill)) {
        return yield* refuse("UsageConflict", [owner, spanId]);
      }
    }

    const separateSpans = owners.size > 1 ? missing : [];

    if (separateSpans.length && trace.missingResponse !== "separate") {
      return yield* refuse("MissingResponse", separateSpans);
    }

    return {
      amount: amount.toString(),
      currency,
      calls,
      owners,
      uncharged,
      separateSpans,
    };
  });

const empty = () => ({
  ids: new Set<string>(),
  billed: false,
  input: 0n,
  output: 0n,
  read: 0n,
  write: 0n,
});

type Subtree = ReturnType<typeof empty>;

type Ledger = Result.Result.Success<ReturnType<typeof priceCalls>>;

const add = (tree: Subtree, owner: string, ledger: Ledger) => {
  const bill = ledger.calls.get(owner);

  if (tree.ids.has(owner)) {
    return;
  }

  tree.ids.add(owner);

  if (!bill) {
    return;
  }

  tree.billed = true;
  const { fresh, read, write, output } = bill.buckets;
  tree.input += BigInt(fresh) + BigInt(read) + BigInt(write);
  tree.read += BigInt(read);
  tree.write += BigInt(write);
  tree.output += BigInt(output);
};

const merge = (a: Subtree, b: Subtree, ledger: Ledger) => {
  const [large, small] = a.ids.size >= b.ids.size ? [a, b] : [b, a];

  for (const owner of small.ids) {
    add(large, owner, ledger);
  }

  return large;
};

const checkAgent = (span: Observation, tree: Subtree, unchecked: boolean) =>
  Result.gen(function* verify() {
    const totals = new Map([
      ["gen_ai.usage.input_tokens", tree.input],
      ["gen_ai.usage.output_tokens", tree.output],
      ["gen_ai.usage.cache_read.input_tokens", tree.read],
      ["gen_ai.usage.cache_write.input_tokens", tree.write],
    ]);

    for (const attribute of Object.keys(span.attributes).toSorted()) {
      if (!attribute.startsWith("gen_ai.usage.")) {
        continue;
      }

      if (!tree.billed && span.attributes[attribute] !== 0) {
        return yield* refuse("AgentWithoutCalls", [span.spanId]);
      }

      if (unchecked) {
        continue;
      }

      const reported = span.attributes[attribute];
      const descendants = totals.get(attribute);

      if (!count(reported) || descendants === undefined) {
        return yield* refuse("InvalidAgentUsage", [span.spanId]);
      }

      if (BigInt(reported) !== descendants) {
        return yield* refuse("AgentMismatch", [span.spanId], {
          difference: {
            attribute,
            reported: String(reported),
            descendants: String(descendants),
          },
        });
      }
    }

    return true;
  });

const checkAgents = (
  queue: Observation[],
  ledger: Ledger,
  unchecked: boolean
) =>
  Result.gen(function* rollUp() {
    const pending = new Map<string, Subtree>();

    for (const span of queue.toReversed()) {
      const tree = pending.get(span.spanId) ?? empty();
      pending.delete(span.spanId);
      const owner = ledger.owners.get(span.spanId);

      if (owner !== undefined) {
        add(tree, owner, ledger);
      }

      const name = operation(span);

      if (ledger.uncharged.has(span.spanId)) {
        if (inference(span)) {
          add(tree, span.spanId, ledger);
        } else if (tree.ids.size) {
          return yield* refuse("InvalidUncharged", [span.spanId]);
        }
      } else if (
        owner === undefined &&
        name !== "fetch_response" &&
        (name === "invoke_agent" || hasUsage(span))
      ) {
        if (!tree.ids.size) {
          return yield* refuse("AgentWithoutCalls", [span.spanId]);
        }

        yield* checkAgent(span, tree, unchecked);
      }

      if (span.parentId !== undefined) {
        const parent = pending.get(span.parentId);
        pending.set(span.parentId, parent ? merge(parent, tree, ledger) : tree);
      }
    }

    return true;
  });

const dispositions = (sorted: Observation[], ledger: Ledger) => {
  const seen = new Set<string>();

  return sorted.map(({ spanId }): typeof Disposition.Type => {
    const owner = ledger.owners.get(spanId) ?? spanId;

    if (owner !== spanId || seen.has(spanId)) {
      return { spanId, kind: "duplicate", of: owner };
    }

    seen.add(spanId);

    if (ledger.uncharged.has(spanId)) {
      return { spanId, kind: "uncharged" };
    }

    const bill = ledger.calls.get(spanId);

    if (!bill) {
      return { spanId, kind: "notBillable" };
    }

    const {
      amount,
      buckets,
      assumedZero,
      unreadAttributes,
      notReported,
      modelSource,
      durationSource,
    } = bill;

    return {
      spanId,
      kind: "billed",
      rateSet: bill.rateSet,
      amount,
      buckets,
      assumedZero,
      unreadAttributes,
      notReported,
      modelSource,
      durationSource,
    };
  });
};

export const quoteTrace = (
  value: Trace
): Result.Result<typeof TraceQuote.Type, TraceRefused> =>
  Result.gen(function* traceBill() {
    const parsed = decode(value);

    if (Result.isFailure(parsed)) {
      return yield* refuse("InvalidTrace", [], {}, malformed(parsed.failure));
    }

    const trace = parsed.success;

    if (!trace.complete) {
      return yield* refuse("IncompleteTrace");
    }

    const { unique, sorted, queue } = yield* forest(trace);
    const ledger = yield* priceCalls(trace, unique);
    const agentTotals = trace.agentTotals ?? "inclusive";
    yield* checkAgents(queue, ledger, agentTotals === "unchecked");

    if (ledger.currency === undefined) {
      return yield* refuse("NoCalls");
    }

    return {
      amount: ledger.amount,
      currency: ledger.currency,
      unit: "picounit" as const,
      spans: dispositions(sorted, ledger),
      missingCache: trace.missingCache,
      missingResponse: trace.missingResponse ?? "refuse",
      separateSpans: ledger.separateSpans,
      agentTotals,
    };
  });
