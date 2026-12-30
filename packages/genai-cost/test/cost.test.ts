import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { genAiCost, Quote } from "../src/index.js";
import { count, price, raw, result, span } from "./fixtures.js";

it.prop(
  "cached tokens are not fresh in either representation",
  { fresh: count, reads: count, writes: count, output: count },
  ({ fresh, reads, writes, output }) => {
    const read = reads + 1;
    const write = writes + 1;
    const buckets = { fresh, read, write, output };
    expect(result(raw(fresh, read, write, output))).toMatchObject({ buckets });
    expect(
      result(span(fresh + read + write, read, write, output))
    ).toMatchObject({ buckets });
  }
);

it.prop(
  "refuses an impossible partition even when each count separately fits",
  { n: count },
  ({ n }) => {
    expect(result(span(n + 1, n + 1, 1, 0))).toBe("ImpossibleCounts");
  }
);

it.prop("never substitutes zero for a missing model", { n: count }, ({ n }) => {
  expect(result({ ...raw(n, 0, 0, 0), model: `absent-${n}` })).toBe(
    "MissingPrice"
  );
});

it.prop(
  "all input selects one tariff for the entire request",
  { f: count, r: count, w: count, o: count },
  ({ f, r, w, o }) => {
    const read = r + 1;
    const write = w + 1;
    const output = o + 1;
    const above = f + read + write;
    const long = { fresh: 23, read: 4, write: { "5m": 29 }, output: 73 };
    const prices = [{ ...price, threshold: { above, long } }];

    for (const extra of [0, 1]) {
      const fresh = f + extra;

      const amount =
        extra === 0
          ? fresh * 10 + read + write * 12 + output * 50
          : fresh * 23 + read * 4 + write * 29 + output * 73;

      for (const call of [
        raw(fresh, read, write, output),
        span(above + extra, read, write, output),
      ]) {
        expect(result({ ...call, prices })).toMatchObject({
          amount: String(amount),
          rateSet: extra === 0 ? "short" : "long",
        });
      }
    }
  }
);

const sessionPrices = [
  { ...price, fresh: 4_000_000, read: 200_000, output: 20_000_000 },
];

it("prices the uncached coding session's tokens without its runtime fee", () => {
  expect(
    result({ ...raw(50_000, 0, 0, 15_000), prices: sessionPrices })
  ).toMatchObject({ amount: "500000000000" });
});

it("prices the cached coding session's tokens without its runtime fee", () => {
  expect(
    result({ ...raw(10_000, 40_000, 0, 15_000), prices: sessionPrices })
  ).toMatchObject({ amount: "348000000000" });
});

const example = raw(2, 3, 5, 7);

const traced = span(10, 3, 5, 7);

const usage = (fields: typeof example.usage) =>
  result({ ...example, usage: { ...example.usage, ...fields } });

const attributes = (fields: typeof example.usage) =>
  result({ ...traced, usage: { ...traced.usage, ...fields } });

it("rejects malformed counts and unknown versions without aliasing fields", () => {
  for (const value of [
    -1,
    0.5,
    Number.MAX_SAFE_INTEGER + 1,
    Number.NaN,
    Infinity,
    "5",
  ]) {
    expect(usage({ input_tokens: value })).toBe("InvalidUsage");
    expect(attributes({ "gen_ai.usage.cache_write.input_tokens": value })).toBe(
      "InvalidUsage"
    );
  }

  for (const input of [example, traced]) {
    expect(result({ ...input, version: "next" })).toBe("UnknownVersion");
  }

  expect(usage({ cache_write_input_tokens: 5 })).toBe("InvalidUsage");
  expect(attributes({ "gen_ai.usage.cache_creation.input_tokens": 5 })).toBe(
    "UnsupportedUsage"
  );
  expect(attributes({ "gen_ai.operation.name": "invoke_agent" })).toBe(
    "NotInference"
  );
  expect(attributes({ "gen_ai.response.model": "other" })).toBe(
    "IdentityMismatch"
  );
  expect(attributes({ "gen_ai.usage.reasoning.output_tokens": 8 })).toBe(
    "ImpossibleCounts"
  );
});

it("does not charge twice for reported text and reasoning subsets", () => {
  expect(
    attributes({
      "gen_ai.request.max_tokens": 500,
      "gen_ai.usage.text.input_tokens": 10,
      "gen_ai.usage.text.cache_read.input_tokens": 3,
      "gen_ai.usage.text.output_tokens": 7,
      "gen_ai.usage.reasoning.output_tokens": 2,
    })
  ).toMatchObject({ amount: "433" });
  expect(attributes({ "gen_ai.usage.text.input_tokens": 9 })).toBe(
    "ImpossibleCounts"
  );
  expect(attributes({ "gen_ai.output.type": "image" })).toBe("ImageTokens");
});

it("records assumptions, not unreported facts", () => {
  const omitted = {
    ...traced,
    usage: {
      "gen_ai.operation.name": "chat",
      "gen_ai.provider.name": "anthropic",
      "gen_ai.usage.input_tokens": 2,
      "gen_ai.usage.output_tokens": 7,
    },
  };

  expect(result(omitted)).toBe("MissingCacheCount");
  expect(usage({ cache_read_input_tokens: null })).toBe("MissingCacheCount");
  expect(
    result({
      ...omitted,
      missingCache: "zero",
      prices: [{ ...price, write: {} }],
    })
  ).toMatchObject({
    amount: "370",
    missingCache: "zero",
    assumedZero: ["read", "write"],
    writeDuration: null,
    notReported: ["service_tier", "speed", "inference_geo", "server_tool_use"],
  });
  expect(result(traced)).toMatchObject({
    durationSource: "caller",
    writeDuration: "5m",
  });
  expect(result(example)).toMatchObject({
    durationSource: "usage",
    writeDuration: "5m",
  });
});

it("refuses the inconsistent duration split in the Messages reference example", () => {
  expect(
    usage({
      input_tokens: 2095,
      cache_creation_input_tokens: 2051,
      cache_read_input_tokens: 2051,
      output_tokens: 503,
      cache_creation: {
        ephemeral_5m_input_tokens: 0,
        ephemeral_1h_input_tokens: 0,
      },
      inference_geo: "global",
      service_tier: "standard",
      speed: "standard",
      server_tool_use: { web_fetch_requests: 2, web_search_requests: 0 },
      output_tokens_details: { thinking_tokens: 0 },
    })
  ).toBe("ImpossibleCounts");
});

it("requires the matching cache write rate", () => {
  expect(usage({ cache_creation: null })).toBe("UnknownDuration");
  const { writeDuration: _duration, ...unverified } = traced;
  expect(result(unverified)).toBe("UnknownDuration");
  expect(
    usage({
      cache_creation: {
        ephemeral_5m_input_tokens: 3,
        ephemeral_1h_input_tokens: 2,
      },
    })
  ).toMatchObject({
    amount: "449",
    writeDuration: null,
    durationSource: "usage",
  });
  expect(result({ ...example, writeDuration: "1h" })).toBe("DurationMismatch");
  expect(
    result({
      ...traced,
      writeDuration: "1h",
      prices: [{ ...price, write: { "5m": 1 } }],
    })
  ).toBe("MissingWritePrice");
  expect(
    usage({
      cache_creation: {
        ephemeral_5m_input_tokens: 0,
        ephemeral_1h_input_tokens: 5,
      },
    })
  ).toMatchObject({ amount: "473", writeDuration: "1h" });
});

it("refuses unpriced modalities, tools and modifiers", () => {
  expect(attributes({ "gen_ai.usage.audio.cache_read.input_tokens": 1 })).toBe(
    "AudioTokens"
  );
  expect(attributes({ "gen_ai.usage.image.output_tokens": 1 })).toBe(
    "ImageTokens"
  );
  expect(attributes({ "openai.response.service_tier": "flex" })).toBe(
    "ServiceTier"
  );
  expect(usage({ service_tier: "batch" })).toBe("ServiceTier");
  expect(usage({ speed: "fast" })).toBe("Speed");
  expect(usage({ inference_geo: "mystery" })).toBe("Region");
  expect(usage({ server_tool_use: { web_search_requests: 1 } })).toBe(
    "WebSearch"
  );
  expect(usage({ server_tool_use: { code_execution_requests: 1 } })).toBe(
    "CodeExecution"
  );
  expect(usage({ server_tool_use: { other: 1 } })).toBe("ServerTools");
  expect(
    usage({
      service_tier: null,
      server_tool_use: { other: 0, web_fetch_requests: 9 },
    })
  ).toMatchObject({
    amount: "433",
    notReported: ["service_tier", "speed", "inference_geo"],
  });
});

it("uses disjoint half-open dates and retains source provenance", () => {
  const next = { ...price, from: price.until, until: "2028-01-01", fresh: 0 };
  expect(result({ ...example, date: price.until })).toBe("DateOutsidePrices");
  expect(
    result({ ...example, date: price.until, prices: [next, price] })
  ).toMatchObject({ amount: "413", price: next });
  expect(
    result({ ...example, prices: [price, { ...next, from: "2026-12-31" }] })
  ).toBe("OverlappingPrices");
  expect(result({ ...example, date: "2026-02-29" })).toBe("InvalidRequest");
  expect(result({ ...example, prices: [{ ...price, source: "no" }] })).toBe(
    "InvalidRequest"
  );
  expect(result({ ...example, prices: [{ ...price, read: -1 }] })).toBe(
    "InvalidRequest"
  );
});

it.effect(
  "the capability returns exact JSON beyond the safe integer range",
  () =>
    Effect.gen(function* exactBill() {
      const n = Number.MAX_SAFE_INTEGER;

      const bill = yield* genAiCost.handler({
        ...raw(n, 0, 0, 1),
        prices: [{ ...price, fresh: n }],
      });

      expect(Schema.is(Quote)(bill)).toBe(true);
      expect(bill.amount).toBe((BigInt(n) ** 2n + 50n).toString());
    })
);
