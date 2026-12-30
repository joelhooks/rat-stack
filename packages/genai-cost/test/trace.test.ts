import { expect, it } from "@effect/vitest";
import { Arbitrary, Effect, Result, Schema } from "effect";

import { genAiTraceCost, quote, quoteTrace, TraceQuote } from "../src/index.js";
import type { TraceRequest } from "../src/index.js";
import { price, raw } from "./fixtures.js";

type Trace = typeof TraceRequest.Type;

type Span = Trace["spans"][number];

const request = (...spans: Span[]): Trace => ({
  traceId: "t",
  complete: true,
  version: "v0.1.0",
  date: price.from,
  prices: [price],
  missingCache: "refuse",
  spans,
});

const operation = "gen_ai.operation.name";

const input = "gen_ai.usage.input_tokens";

const output = "gen_ai.usage.output_tokens";

const response = "gen_ai.response.id";

const agent = (spanId: string, total: number): Span => ({
  spanId,
  attributes: { [operation]: "invoke_agent", [input]: total },
});

const call = (spanId: string, tokens: number): Span => ({
  spanId,
  attributes: {
    [operation]: "chat",
    "gen_ai.provider.name": "anthropic",
    "gen_ai.request.model": price.model,
    [response]: spanId,
    [input]: tokens,
    [output]: 1,
    "gen_ai.usage.cache_read.input_tokens": 0,
    "gen_ai.usage.cache_write.input_tokens": 0,
    "gen_ai.input.messages": "PRIVATE",
  },
});

const result = (trace: Trace) =>
  Result.match(quoteTrace(trace), {
    onSuccess: (bill) => bill,
    onFailure: (error) => error,
  });

const calls = Arbitrary.schema(
  Schema.Array(
    Schema.Struct({
      tokens: Schema.Int.check(
        Schema.isBetween({ minimum: 1, maximum: 10_000 })
      ),
      repeat: Schema.Boolean,
      layer: Schema.Boolean,
      rank: Schema.Int,
    })
  ).check(Schema.isMinLength(1), Schema.isMaxLength(12))
);

it.prop(
  "bills the original calls, not the exporter deliveries",
  { real: calls },
  ({ real }) => {
    const total = real.reduce((n, c) => n + c.tokens, 0);
    const inner = { ...agent("inner", total), parentId: "outer" };
    const outer = agent("outer", total);

    const deliveries = real
      .flatMap(({ tokens, repeat, layer, rank }, i) => {
        const client = { ...call(`client${i}`, tokens), parentId: "inner" };

        const gateway = {
          ...client,
          parentId: client.spanId,
          spanId: `gateway${i}`,
        };

        return [
          client,
          ...(repeat ? [client] : []),
          ...(layer ? [gateway] : []),
        ].map((span, index) => ({ span, rank: index === 0 ? rank : -rank }));
      })
      .toSorted((a, b) => a.rank - b.rank)
      .map((item) => item.span);

    const trace = request(inner, ...deliveries, outer);
    const bill = Result.getOrThrow(quoteTrace(trace));
    expect(bill.amount).toBe(String(total * 10 + real.length * 50));
    expect(
      bill.spans.filter((s) => s.kind === "billed").map((s) => s.spanId)
    ).toEqual(real.map((_, i) => `client${i}`).toSorted());
    expect(bill.spans).toHaveLength(deliveries.length + 2);
    expect(result({ ...trace, spans: trace.spans.toReversed() })).toEqual(bill);
    expect(JSON.stringify(bill)).not.toContain("PRIVATE");
    expect(result(request(...deliveries, inner))).toMatchObject({
      reason: "MissingParent",
    });
    expect(result(request(inner, outer))).toMatchObject({
      reason: "AgentWithoutCalls",
    });
    expect(result({ ...trace, complete: false })).toMatchObject({
      reason: "IncompleteTrace",
    });
    const lost = deliveries.filter((s) => s.attributes[response] !== "client0");
    expect(result(request(inner, ...lost, outer))).toMatchObject({
      reason: real.length === 1 ? "AgentWithoutCalls" : "AgentMismatch",
    });
  }
);

it.prop(
  "keeps ordinary parents and children without hiding a possible inference",
  { real: calls },
  ({ real }) => {
    const root = {
      spanId: "http",
      attributes: { "http.request.method": "POST" },
    };

    const total = real.reduce((sum, c) => sum + c.tokens, 0);
    const parent = { ...agent("agent", total), parentId: root.spanId };

    const deliveries = real
      .flatMap(({ tokens, repeat, rank }, i) => {
        const client = {
          ...call(`client${i}`, tokens),
          parentId: parent.spanId,
        };

        const bridge = {
          spanId: `bridge${i}`,
          parentId: client.spanId,
          attributes: {},
        };

        const gateway = {
          ...client,
          spanId: `gateway${i}`,
          parentId: bridge.spanId,
        };

        const db = {
          spanId: `db${i}`,
          parentId: gateway.spanId,
          attributes: { "db.system": "sqlite" },
        };

        return [client, bridge, gateway, db, ...(repeat ? [bridge] : [])].map(
          (span) => ({ span, rank })
        );
      })
      .toSorted((a, b) => a.rank - b.rank)
      .map((item) => item.span);

    const bill = Result.getOrThrow(
      quoteTrace(request(...deliveries, parent, root))
    );

    expect(bill.amount).toBe(String(total * 10 + real.length * 50));
    expect(bill.spans.filter((s) => s.kind === "notBillable")).toHaveLength(
      2 + 2 * real.length
    );
    expect(bill.spans.filter((s) => s.kind === "duplicate")).toHaveLength(
      real.length + real.filter((c) => c.repeat).length
    );
    const suspect = { ...root, attributes: { [input]: total } };

    const refusal = Result.getOrThrow(
      Result.flip(quoteTrace(request(suspect, parent, ...deliveries)))
    );

    expect(refusal.reason).toBe("InvalidOperation");
    expect(refusal.spanIds).toEqual([root.spanId]);
    expect(refusal.message).toContain(operation);
    const nested = { ...call("other", 1), parentId: "bridge0" };
    expect(result(request(root, parent, ...deliveries, nested))).toMatchObject({
      reason: "AmbiguousNesting",
    });
  }
);

const first = call("a", 3);

const second = call("b", 5);

const layer = { ...first, spanId: "c" };

const withoutResponse = ({
  [response]: ignored,
  ...attributes
}: Span["attributes"]) => attributes;

const noId = {
  ...first,
  attributes: withoutResponse(first.attributes),
};

it("names the assumptions and never waives contradictory evidence", () => {
  expect(result(request(noId))).toMatchObject({
    amount: "80",
    separateSpans: [],
  });
  const trace = request(noId, second);
  expect(result(trace)).toMatchObject({
    reason: "MissingResponse",
    spanIds: ["a"],
  });

  const policy = {
    missingResponse: "separate",
    agentTotals: "unchecked",
  } as const;

  expect(result({ ...trace, ...policy })).toMatchObject({
    ...policy,
    separateSpans: ["a"],
    amount: "180",
  });
  const nested = request(first, { ...second, parentId: "a" });
  expect(result({ ...nested, ...policy })).toMatchObject({
    reason: "AmbiguousNesting",
  });
  expect(
    result({ ...request({ ...noId, parentId: "b" }, second), ...policy })
  ).toMatchObject({ reason: "AmbiguousNesting" });
  const mismatch = request(agent("agent", 8), { ...first, parentId: "agent" });
  expect(result(mismatch)).toMatchObject({
    reason: "AgentMismatch",
    difference: { reported: "8", descendants: "3" },
  });
  expect(result({ ...mismatch, ...policy })).toMatchObject({
    ...policy,
    amount: "80",
  });
  expect(result({ ...request(agent("agent", 0)), ...policy })).toMatchObject({
    reason: "AgentWithoutCalls",
  });
  expect(result({ ...request(first, layer, layer), ...policy })).toMatchObject({
    amount: "80",
    spans: [
      { kind: "billed" },
      { kind: "duplicate", of: "a" },
      { kind: "duplicate", of: "a" },
    ],
  });
  expect(
    result({ ...request(first, { ...layer, parentId: "unknown" }), ...policy })
  ).toMatchObject({ reason: "MissingParent" });

  for (const status of ["failed", "unfinished"] as const) {
    expect(
      result({
        ...request(first, {
          ...second,
          status,
          attributes: { [operation]: "chat" },
        }),
        ...policy,
      })
    ).toMatchObject({
      reason: status === "unfinished" ? "Unfinished" : "MissingUsage",
      spanIds: ["b"],
    });
  }
});

it("counts a layer in each containing agent but only once in their common ancestor", () => {
  const left = { ...agent("left", 3), parentId: "root" };
  const right = { ...agent("right", 3), parentId: "root" };
  expect(
    result(
      request(
        agent("root", 3),
        left,
        right,
        { ...first, parentId: "left" },
        { ...layer, parentId: "right" }
      )
    )
  ).toMatchObject({ amount: "80" });
});

it("refuses contradictory reasoning subsets even if the first layer omitted them", () => {
  const reasoning = "gen_ai.usage.reasoning.output_tokens";

  const outer = {
    ...layer,
    attributes: { ...layer.attributes, [reasoning]: 1 },
  };

  const inner = {
    ...layer,
    spanId: "d",
    attributes: { ...layer.attributes, [reasoning]: 0 },
  };

  expect(result(request(inner, first, outer))).toMatchObject({
    reason: "UsageConflict",
    spanIds: ["c", "d"],
  });
});

it("keeps a retry with final usage and ignores only identical redeliveries", () => {
  const failed = { ...first, status: "failed" } as const;

  const reordered = {
    ...failed,
    attributes: Object.fromEntries(
      Object.entries(first.attributes).toReversed()
    ),
  };

  expect(result(request(failed, second, reordered))).toMatchObject({
    amount: "180",
    spans: [
      { kind: "billed" },
      { kind: "duplicate", of: "a" },
      { kind: "billed" },
    ],
  });

  const conflict = {
    ...first,
    attributes: { ...first.attributes, "gen_ai.input.messages": "SECRET" },
  };

  const refusal = result(request(first, conflict));
  expect(refusal).toMatchObject({ reason: "SpanConflict" });
  expect(JSON.stringify(refusal)).not.toContain("SECRET");
});

it("rejects conflicting IDs, rates and layers without returning content", () => {
  expect(result(request(first, call("a", 4)))).toMatchObject({
    reason: "SpanConflict",
  });
  expect(
    result(
      request(first, {
        ...layer,
        attributes: { ...layer.attributes, [output]: 2 },
      })
    )
  ).toMatchObject({ reason: "UsageConflict" });
  const euro = { ...price, model: "other", currency: "EUR" };

  const trace = request(first, {
    ...second,
    attributes: { ...second.attributes, "gen_ai.request.model": "other" },
  });

  expect(result({ ...trace, prices: [price, euro] })).toMatchObject({
    reason: "MixedCurrencies",
  });
  const refused = result(trace);
  expect(refused).toMatchObject({
    reason: "CallRefused",
    spanIds: ["b"],
    call: { reason: "MissingPrice" },
  });
  expect(JSON.stringify(refused)).not.toContain("PRIVATE");
  expect(result({ ...trace, date: "invalid" })).toMatchObject({
    reason: "InvalidTrace",
  });
  expect(result(request({ ...first, parentId: "a" }))).toMatchObject({
    reason: "Cycle",
  });
  expect(
    result(request({ ...first, parentId: "b" }, { ...second, parentId: "a" }))
  ).toMatchObject({ reason: "Cycle" });
});

it("requires calls under agents and non-fetch usage summaries", () => {
  const remote = {
    spanId: "remote",
    attributes: { [operation]: "invoke_agent" },
  };

  expect(result(request(remote, first))).toMatchObject({
    reason: "AgentWithoutCalls",
  });
  expect(
    result({ ...request(remote, first), agentTotals: "unchecked" })
  ).toMatchObject({ reason: "AgentWithoutCalls" });

  for (const name of [
    "invoke_workflow",
    "invoke_runner",
    "execute_tool",
    "plan",
    "retrieval",
  ]) {
    const summary = {
      spanId: "sum",
      attributes: { [operation]: name, [input]: 5 },
    };

    expect(result(request(summary, first))).toMatchObject({
      reason: "AgentWithoutCalls",
    });
    expect(
      result(request(summary, { ...first, parentId: "sum" }))
    ).toMatchObject({ reason: "AgentMismatch" });
    expect(
      result(request(summary, { ...second, parentId: "sum" }))
    ).toMatchObject({ amount: "100" });
  }

  expect(
    result(
      request(first, {
        spanId: "fetch",
        attributes: { [operation]: "fetch_response", [input]: 5 },
      })
    )
  ).toMatchObject({ amount: "80" });
});

it("a free attempt cannot account for reported usage under either totals policy", () => {
  const free: Span = {
    spanId: "f",
    parentId: "ag",
    status: "failed",
    attributes: { [operation]: "chat", "http.response.status_code": 429 },
  };

  for (const name of ["invoke_agent", "invoke_workflow"]) {
    const summary = {
      spanId: "ag",
      attributes: { [operation]: name, [input]: 1000, [output]: 100 },
    };

    expect(
      result({ ...request(summary, first), agentTotals: "unchecked" })
    ).toMatchObject({ reason: "AgentWithoutCalls", spanIds: ["ag"] });

    for (const agentTotals of ["inclusive", "unchecked"] as const) {
      const policy = { agentTotals, uncharged: ["f"] };
      expect(
        result({ ...request(summary, free, first), ...policy })
      ).toMatchObject({ reason: "AgentWithoutCalls", spanIds: ["ag"] });

      const zero = {
        ...summary,
        attributes: { [operation]: name, [input]: 0, [output]: 0 },
      };

      expect(
        result({ ...request(zero, free, first), ...policy })
      ).toMatchObject({ amount: "80" });
    }
  }
});

it("only unfinished spans that could change the bill block pricing", () => {
  const open: Span = { spanId: "open", status: "unfinished", attributes: {} };

  const tool = {
    ...open,
    spanId: "tool",
    attributes: { [operation]: "execute_tool" },
  };

  expect(result(request(open, tool, first))).toMatchObject({ amount: "80" });

  for (const attributes of [
    { [operation]: "invoke_agent" },
    { [operation]: "execute_tool", [input]: 0 },
  ]) {
    expect(result(request({ ...open, attributes }, first))).toMatchObject({
      reason: "Unfinished",
    });
  }

  expect(
    result(
      request(
        { ...open, attributes: { "gen_ai.request.model": price.model } },
        first
      )
    )
  ).toMatchObject({ reason: "InvalidOperation" });

  const listed = {
    spanId: "free",
    attributes: { [operation]: "chat", [response]: "a" },
  };

  expect(
    result({ ...request(first, listed), uncharged: ["free"] })
  ).toMatchObject({ reason: "InvalidUncharged", spanIds: ["free", "a"] });
});

it("accepts only explicit usage-free exemptions, never partial usage", () => {
  const free: Span = {
    spanId: "free",
    attributes: { [operation]: "chat" },
    status: "failed",
  };

  const remote: Span = {
    spanId: "remote",
    attributes: { [operation]: "invoke_agent" },
  };

  const exempt = (...spans: Span[]) =>
    result({ ...request(...spans), uncharged: ["free"] });

  expect(exempt(first, free)).toMatchObject({
    amount: "80",
    spans: [{ kind: "billed" }, { kind: "uncharged" }],
  });
  expect(exempt(first, { ...free, status: "unfinished" })).toMatchObject({
    amount: "80",
  });
  expect(exempt(free)).toMatchObject({ reason: "NoCalls" });
  expect(exempt(first, remote, { ...free, parentId: "remote" })).toMatchObject({
    amount: "80",
  });
  expect(
    result({ ...request(remote, first), uncharged: ["remote"] })
  ).toMatchObject({
    amount: "80",
    spans: [{ kind: "billed" }, { kind: "uncharged" }],
  });
  expect(
    result({
      ...request(remote, first, { ...free, parentId: "remote" }),
      uncharged: ["free", "remote"],
    })
  ).toMatchObject({ reason: "InvalidUncharged" });
  expect(exempt(first)).toMatchObject({ reason: "InvalidUncharged" });

  for (const attributes of [
    { [operation]: "execute_tool" },
    { [operation]: "chat", [input]: 0 },
    { [operation]: "invoke_agent", [output]: 0 },
    { [operation]: "chat", [response]: "a" },
  ]) {
    expect(exempt(first, { ...free, attributes })).toMatchObject({
      reason: "InvalidUncharged",
    });
  }

  const partial = { ...call("free", 2), status: "unfinished" } as const;
  expect(result(request(first, partial))).toMatchObject({
    reason: "Unfinished",
  });
  expect(exempt(first, partial)).toMatchObject({ reason: "Unfinished" });
});

it("allows metadata without an operation and retains quote warnings but no values", () => {
  const meta = {
    spanId: "meta",
    attributes: {
      "gen_ai.conversation.id": "SECRET",
      "gen_ai.prompt.name": "PRIVATE",
    },
  };

  const bill = Result.getOrThrow(quoteTrace(request(meta, first)));
  expect(bill.spans).toMatchObject([
    { modelSource: "request", durationSource: "none" },
    { kind: "notBillable" },
  ]);
  const billed = bill.spans.find((row) => row.kind === "billed");
  expect(billed?.unreadAttributes).toContain("gen_ai.input.messages");
  expect(billed?.notReported).toContain("service_tier");
  expect(JSON.stringify(bill)).not.toMatch(/PRIVATE|SECRET/u);
});

const read = "gen_ai.usage.cache_read.input_tokens";

const write = "gen_ai.usage.cache_write.input_tokens";

const usageCases = {
  n: Arbitrary.schema(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 }))
  ),
  nested: Arbitrary.schema(Schema.Boolean),
};

it.prop(
  "checks every layer even when sibling gateways arrive first",
  usageCases,
  ({ n, nested }) => {
    const client: Span = {
      ...first,
      writeDuration: "5m",
      attributes: {
        ...first.attributes,
        [input]: n + 4,
        [read]: 1,
        [write]: 2,
      },
    };

    const gateway: Span = nested
      ? { ...client, spanId: "gateway", parentId: "a" }
      : { ...client, spanId: "gateway" };

    const compare = (other: Span) =>
      result({
        ...request(other, client),
        prices: [price, { ...price, model: "alias" }],
      });

    expect(compare(gateway)).toMatchObject({
      amount: String((n + 1) * 10 + 1 + 24 + 50),
    });

    for (const changes of [
      { [input]: n + 5 },
      { [input]: n + 5, [read]: 2 },
      { [input]: n + 5, [write]: 3 },
      { [output]: 2 },
      { "gen_ai.request.model": "alias" },
    ]) {
      expect(
        compare({
          ...gateway,
          attributes: { ...gateway.attributes, ...changes },
        })
      ).toMatchObject({ reason: "UsageConflict" });
    }

    expect(compare({ ...gateway, writeDuration: "1h" })).toMatchObject({
      reason: "UsageConflict",
    });

    for (const change of [
      { status: "failed" },
      { parentId: "other" },
      { model: price.model },
      { writeDuration: "1h" },
    ] as const) {
      expect(compare({ ...client, ...change })).toMatchObject({
        reason: "SpanConflict",
      });
    }

    const total = {
      ...agent("agent", n + 4),
      attributes: {
        [operation]: "invoke_agent",
        [input]: n + 4,
        [read]: 1,
        [write]: 2,
        [output]: 1,
      },
    };

    const under = { ...client, parentId: "agent" };
    expect(result(request(total, under))).toMatchObject({
      amount: String((n + 1) * 10 + 75),
    });

    for (const key of [output, read, write]) {
      expect(
        result(
          request(
            { ...total, attributes: { ...total.attributes, [key]: n + 5 } },
            under
          )
        )
      ).toMatchObject({ reason: "AgentMismatch" });
    }

    expect(
      result(
        request(
          {
            ...total,
            attributes: {
              ...total.attributes,
              "gen_ai.usage.reasoning.output_tokens": 1,
            },
          },
          under
        )
      )
    ).toMatchObject({ reason: "InvalidAgentUsage" });
  }
);

it.prop(
  "distinguishes missing and malformed response IDs and rejects unknown operations",
  usageCases,
  ({ n, nested }) => {
    const idless = { ...noId, spanId: "anonymous" };
    const sibling = nested ? { ...idless, parentId: "b" } : idless;
    expect(result(request(second, sibling))).toMatchObject({
      reason: nested ? "AmbiguousNesting" : "MissingResponse",
    });

    for (const bad of [n, "", " ", null]) {
      expect(
        result({
          ...request(second, {
            ...idless,
            attributes: { ...idless.attributes, [response]: bad },
          }),
          missingResponse: "separate",
        })
      ).toMatchObject({ reason: "InvalidResponse" });
    }

    for (const name of ["embeddings", `invoke_crew${n}`]) {
      const refusal = Result.getOrThrow(
        Result.flip(
          quoteTrace(
            request(first, {
              spanId: "other",
              attributes: { [operation]: name },
            })
          )
        )
      );

      expect(refusal.reason).toBe("UnknownOperation");
      expect(refusal.message).toContain(name);
    }
  }
);

it.prop(
  "each call crosses the threshold independently",
  {
    n: Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100_000 }))
    ),
  },
  ({ n }) => {
    const trace = request(call("a", n), call("b", n), call("c", n + 1));
    const long = { fresh: 30, read: 5, write: {}, output: 80 };
    expect(
      result({
        ...trace,
        prices: [{ ...price, threshold: { above: n, long } }],
      })
    ).toMatchObject({ amount: String(2 * (n * 10 + 50) + (n + 1) * 30 + 80) });
  }
);

it("reports the first malformed path, never the value, for both contracts", () => {
  const incomplete = { ...price };
  Reflect.deleteProperty(incomplete, "threshold");
  const single = quote({ ...raw(1, 0, 0, 0), prices: [incomplete] });
  const trace = request(call("a", 1));
  const whole = quoteTrace({ ...trace, prices: [incomplete] });
  expect(Result.isFailure(single) && single.failure.message).toContain(
    "prices[0].threshold"
  );
  expect(Result.isFailure(whole) && whole.failure.message).toContain(
    "prices[0].threshold"
  );

  const malformed = quoteTrace({
    ...trace,
    spans: [{ spanId: "a", attributes: { "bad. Fix: field": Number.NaN } }],
  });

  const message = Result.isFailure(malformed) && malformed.failure.message;
  expect(message).toContain('spans[0].attributes["bad. Fix\\u003a field"]');
  expect(message).not.toContain("NaN");
});

it("reports the selected rate set on each billed row", () => {
  const trace = request(call("a", 1), call("b", 2));
  const long = { fresh: 20, read: 2, output: 100, write: {} };
  expect(
    result({ ...trace, prices: [{ ...price, threshold: { above: 1, long } }] })
  ).toMatchObject({
    spans: [
      { kind: "billed", rateSet: "short" },
      { kind: "billed", rateSet: "long" },
    ],
  });
});

it.effect("prices a deep trace through the unmounted capability", () =>
  Effect.gen(function* deep() {
    const chain = Array.from({ length: 12_000 }, (_, i) => ({
      ...agent(String(i), 3),
      parentId: String(i + 1),
    }));

    const bill = yield* genAiTraceCost.handler(
      request(
        { ...first, parentId: "0" },
        ...chain,
        agent(String(chain.length), 3)
      )
    );

    expect(bill.amount).toBe("80");
    expect(Schema.is(TraceQuote)(bill)).toBe(true);
  })
);
