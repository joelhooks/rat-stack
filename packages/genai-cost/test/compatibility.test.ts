import { expect, it } from "@effect/vitest";
import { Effect, Result } from "effect";

import { fenceMessage } from "../../core/test/fixtures/fence-message.js";
import { genAiCost, quote } from "../src/index.js";
import { count, price, raw, result, span } from "./fixtures.js";

const message = raw(11, 3, 5, 7);

const usage = {
  ...message.usage,
  output_tokens_details: { thinking_tokens: 2 },
  server_tool_use: { web_fetch_requests: 2, web_search_requests: 0 },
  service_tier: "standard",
  speed: "standard",
  inference_geo: "global",
  iterations: [],
  fallback_credit: null,
};

const inference = span(19, 3, 5, 7);

const attributes = (fields: typeof inference.usage) =>
  result({ ...inference, usage: { ...inference.usage, ...fields } });

it("prices the complete Messages field set, distinguishing empty fields from billing adjustments", () => {
  expect(result({ ...message, usage })).toMatchObject({
    amount: "523",
    unit: "picounit",
    modelSource: "caller",
    notReported: [],
  });
  expect(
    result({
      ...message,
      usage: { ...usage, iterations: null, new_field: null },
    })
  ).toMatchObject({ notReported: ["new_field"] });
  expect(
    result({
      ...message,
      usage: { ...usage, iterations: [{ type: "compaction" }] },
    })
  ).toBe("Iterations");
  expect(
    result({
      ...message,
      usage: { ...usage, fallback_credit: { type: "redeemed" } },
    })
  ).toBe("FallbackCredit");

  const refusal = quote({
    ...message,
    usage: { ...usage, new_field: "private-value" },
  });

  expect(Result.isFailure(refusal)).toBe(true);

  if (Result.isFailure(refusal)) {
    expect(refusal.failure.message).toContain("new_field");
    expect(refusal.failure.message).not.toContain("private-value");
    expect(fenceMessage(refusal.failure.message)).toBeDefined();
  }
});

it("reports unread names without their values and records model precedence", () => {
  const bill = attributes({
    "gen_ai.output.type": "json",
    "gen_ai.usage.audio.input_tokens": 0,
    "gen_ai.usage.image.output_tokens": 0,
    "container.image.name": "private-image",
    "gen_ai.request.max_tokens": 20,
    "gen_ai.request.model": "private-alias",
    "gen_ai.response.model": price.model,
    "gen_ai.input.messages": "private-prompt",
  });

  expect(bill).toMatchObject({
    amount: "523",
    modelSource: "response",
    unreadAttributes: [
      "gen_ai.request.model",
      "container.image.name",
      "gen_ai.request.max_tokens",
      "gen_ai.input.messages",
    ],
  });
  expect(JSON.stringify(bill)).not.toContain("private-");
  expect(result(inference)).toMatchObject({
    modelSource: "request",
    unreadAttributes: [],
  });
  const { "gen_ai.request.model": _model, ...withoutModel } = inference.usage;
  expect(result({ ...inference, usage: withoutModel })).toMatchObject({
    modelSource: "caller",
  });
  expect(attributes({ "gen_ai.output.type": "speech" })).toBe("AudioTokens");
  expect(attributes({ "gen_ai.provider.name": "another" })).toBe(
    "UnsupportedProvider"
  );
  expect(result({ ...inference, provider: "another" })).toBe(
    "IdentityMismatch"
  );
  expect(result({ ...message, provider: "another" })).toBe("IdentityMismatch");
});

it("refuses invalid intervals, unrepresentable rates and malformed tool counts", () => {
  expect(
    result({ ...message, prices: [{ ...price, until: price.from }] })
  ).toBe("InvalidInterval");

  for (const rate of [0.125, Number.MAX_SAFE_INTEGER + 1]) {
    expect(result({ ...message, prices: [{ ...price, fresh: rate }] })).toBe(
      "InvalidRequest"
    );
  }

  for (const requests of [-1, 0.5, "0", Number.MAX_SAFE_INTEGER + 1]) {
    expect(
      result({
        ...message,
        usage: { ...usage, server_tool_use: { web_fetch_requests: requests } },
      })
    ).toBe("ServerTools");
  }
});

it.effect("the capability refuses with the fence grammar", () =>
  Effect.gen(function* refused() {
    const failure = yield* Effect.flip(
      genAiCost.handler({ ...message, prices: [] })
    );

    expect(failure.reason).toBe("MissingPrice");
    expect(fenceMessage(failure.message)).toBeDefined();
  })
);

it.prop(
  "selects a rate by both model and day independent of row order",
  { n: count, rate: count },
  ({ n, rate }) => {
    const year = 2020 + (n % 5);
    const model = `mock-${n % 3}`;
    const from = `${year}-01-01`;

    const prices = [0, 1, 2].flatMap((id) =>
      [2020, 2021, 2022, 2023, 2024].map((start) => ({
        ...price,
        model: `mock-${id}`,
        from: `${start}-01-01`,
        until: `${start + 1}-01-01`,
        fresh: rate + start * 10 + id,
      }))
    );

    if (n % 2 === 0) {
      prices.reverse();
    }

    expect(
      result({ ...raw(1, 0, 0, 0), model, date: `${year}-06-01`, prices })
    ).toMatchObject({
      amount: String(rate + year * 10 + (n % 3)),
      price: { model, from },
    });
  }
);
