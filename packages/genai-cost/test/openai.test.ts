import { expect, it } from "@effect/vitest";
import { Result, Schema } from "effect";

import { quote, quoteTrace, Request, Quote } from "../src/index.js";
import type { Input } from "../src/schemas.js";
import { count, price, raw, result, span } from "./fixtures.js";

const isBill = Schema.is(Quote);

const standard = {
  ...price,
  provider: "openai",
  write: { "30m": 14, "12h": 31 },
};

const call = (
  usage: Input["usage"],
  format: Input["format"] = "responses"
): Input => ({
  ...raw(0, 0, 0, 0),
  format,
  version: "7.82.1",
  provider: "openai",
  prices: [standard],
  usage,
});

const response = (
  input: number,
  read: number,
  write: number,
  output: number
) => ({
  input_tokens: input,
  input_tokens_details: { cached_tokens: read, cache_write_tokens: write },
  output_tokens: output,
  output_tokens_details: { reasoning_tokens: 0 },
  total_tokens: input + output,
});

const details = (short: number, long: number) => ({
  ttl_30m_tokens: short,
  ttl_12h_tokens: long,
});

const attributes = (
  input: number,
  read: number,
  write: number,
  output: number
) => ({
  ...span(input, read, write, output).usage,
  "gen_ai.provider.name": "openai",
});

const chat = (input: number, read: number, write: number, output: number) => ({
  prompt_tokens: input,
  prompt_tokens_details: { cached_tokens: read, cache_write_tokens: write },
  completion_tokens: output,
  total_tokens: input + output,
});

it.prop(
  "Responses, Chat and spans bill each token once",
  { f: count, r: count, w: count, o: count },
  ({ f, r, w, o }) => {
    const input = f + r + w + 2;
    const output = o + 3;
    const read = r + 1;
    const write = w + 1;
    const usage = response(input, read, write, output);
    const completions = chat(input, read, write, output);

    const traced = {
      ...span(input, read, write, output),
      provider: "openai",
      usage: {
        ...attributes(input, read, write, output),
        "gen_ai.usage.reasoning.output_tokens": 1,
      },
    };

    const long = {
      fresh: 20,
      read: 2,
      write: { "30m": 28, "12h": 62 },
      output: 75,
    };

    for (const extra of [0, 1]) {
      const prices = [
        { ...standard, threshold: { above: input - extra, long } },
      ];

      const amount =
        extra === 0
          ? 10 * f + read + 14 * write + 50 * output
          : 20 * f + 2 * read + 28 * write + 75 * output;

      for (const request of [
        call({ ...usage, output_tokens_details: { reasoning_tokens: 1 } }),
        call(
          {
            ...completions,
            completion_tokens_details: {
              accepted_prediction_tokens: 1,
              rejected_prediction_tokens: 1,
              reasoning_tokens: 1,
            },
          },
          "chat_completions"
        ),
        traced,
      ]) {
        expect(
          result({ ...request, writeDuration: "30m", prices })
        ).toMatchObject({
          amount: String(amount),
          buckets: { fresh: f, read, write, output },
        });
      }
    }
  }
);

it.prop(
  "both durations replace fresh input even in a mixed write",
  { a: count, b: count },
  ({ a, b }) => {
    const short = a + 1;
    const long = b + 1;
    const write = short + long;
    const usage = response(write + 2, 1, write, 1);

    const mixed = call({
      ...usage,
      input_tokens_details: {
        ...usage.input_tokens_details,
        cache_write_tokens_details: details(short, long),
      },
    });

    const bill = result(mixed);
    expect(bill).toMatchObject({
      amount: String(61 + short * 14 + long * 31),
      writeDuration: null,
      durationSource: "usage",
      writeSplit: [
        { duration: "30m", tokens: short },
        { duration: "12h", tokens: long },
      ],
    });
    expect(isBill(bill)).toBe(true);
    expect(result({ ...mixed, writeDuration: "30m" })).toBe("DurationMismatch");
    expect(
      result({ ...mixed, prices: [{ ...standard, write: { "30m": 1 } }] })
    ).toBe("MissingWritePrice");

    const higher = {
      fresh: 20,
      read: 2,
      write: { "30m": 28, "12h": 62 },
      output: 75,
    };

    expect(
      result({
        ...mixed,
        prices: [
          { ...standard, threshold: { above: write + 1, long: higher } },
        ],
      })
    ).toMatchObject({
      amount: String(97 + short * 28 + long * 62),
      rateSet: "long",
    });
    const anthropic = raw(1, 1, write, 1);
    expect(
      result({
        ...anthropic,
        usage: {
          ...anthropic.usage,
          cache_creation: {
            ephemeral_5m_input_tokens: short,
            ephemeral_1h_input_tokens: long,
          },
        },
      })
    ).toMatchObject({ amount: String(61 + short * 12 + long * 20) });
  }
);

it("uses the reasoning guide's 1186 output tokens including 1024 reasoning tokens", () => {
  expect(
    result(
      call({
        ...response(75, 0, 0, 1186),
        output_tokens_details: { reasoning_tokens: 1024 },
      })
    )
  ).toMatchObject({
    amount: "60050",
    notReported: [
      "service_tier",
      "background",
      "regional_processing",
      "fedramp",
      "private_inference",
      "web_search",
      "file_search",
      "containers",
    ],
  });
});

it("uses the caching guide's reported 12000 reads, not the 15000 matched position", () => {
  expect(result(call(response(18_000, 12_000, 0, 0)))).toMatchObject({
    amount: "72000",
    buckets: { fresh: 6000, read: 12_000 },
  });
});

it("requires explicit pricing, duration, and reconcilable cache and output counts", () => {
  const usage = response(5, 1, 3, 2);
  const req = call(usage);
  expect(result(req)).toBe("UnknownDuration");
  expect(
    result({
      ...req,
      writeDuration: "12h",
      prices: [{ ...standard, write: "fresh" }],
    })
  ).toMatchObject({ amount: "141" });
  expect(
    result({
      ...req,
      writeDuration: "12h",
      prices: [{ ...standard, write: {} }],
    })
  ).toBe("MissingWritePrice");
  expect(result(call({ ...usage, total_tokens: 8 }))).toBe("ImpossibleCounts");
  expect(
    result(
      call({
        ...usage,
        input_tokens_details: {
          ...usage.input_tokens_details,
          cache_write_tokens_details: details(1, 1),
        },
      })
    )
  ).toBe("ImpossibleCounts");
  expect(result(call(chat(3, 1, 3, 1), "chat_completions"))).toBe(
    "ImpossibleCounts"
  );
  expect(
    result(
      call(
        {
          ...chat(3, 1, 0, 1),
          completion_tokens_details: { rejected_prediction_tokens: 2 },
        },
        "chat_completions"
      )
    )
  ).toBe("ImpossibleCounts");
  expect(
    result({
      ...call(chat(4, 1, 3, 1), "chat_completions"),
      writeDuration: "12h",
    })
  ).toBe("DurationMismatch");

  const absent = call(
    { prompt_tokens: 1, completion_tokens: 0, total_tokens: 1 },
    "chat_completions"
  );

  expect(result(absent)).toBe("MissingCacheCount");
  expect(result({ ...absent, missingCache: "zero" })).toMatchObject({
    amount: "10",
    assumedZero: ["read", "write"],
  });
  const { threshold: _threshold, ...noChoice } = standard;
  expect(Schema.is(Request)({ ...req, prices: [noChoice] })).toBe(false);
});

it("uses the actual tier, refusing a risky request when it is absent", () => {
  const usage = response(1, 0, 0, 0);

  const traced = (extra: Input["usage"]) =>
    result({
      ...call(
        {
          ...attributes(1, 0, 0, 0),
          "openai.request.service_tier": "priority",
          ...extra,
        },
        "gen_ai"
      ),
      version: "v0.1.0",
    });

  for (const tier of [
    "auto",
    "priority",
    "flex",
    "ultrafast",
    "fast",
    "scale",
    "standard",
    "unknown",
  ]) {
    expect(result(call({ ...usage, service_tier: tier }))).toBe("ServiceTier");
    expect(traced({ "openai.response.service_tier": tier })).toBe(
      "ServiceTier"
    );
  }

  expect(result(call({ ...usage, service_tier: "default" }))).toMatchObject({
    amount: "10",
  });
  expect(traced({ "openai.response.service_tier": "default" })).toMatchObject({
    amount: "10",
    unreadAttributes: ["openai.request.service_tier"],
  });
  expect(traced({})).toBe("ServiceTier");
  expect(traced({ "openai.response.service_tier": null })).toBe("ServiceTier");
  expect(traced({ "openai.request.service_tier": "default" })).toMatchObject({
    amount: "10",
  });
  const unset = traced({ "openai.request.service_tier": null });
  expect(isBill(unset) && unset.notReported).toContain("service_tier");
  const absent = traced({ "openai.request.service_tier": "auto" });
  expect(isBill(absent) && absent.notReported).toContain("service_tier");
  expect(traced({ "openai.api.type": "another" })).toBe("UnsupportedUsage");

  for (const provider of ["azure.ai.openai", "aws.bedrock", "other"]) {
    expect(traced({ "gen_ai.provider.name": provider })).toBe(
      "UnsupportedProvider"
    );
  }
});

it("requires consistent vendors before pricing and checks each span’s duration", () => {
  const open = {
    spanId: "a",
    writeDuration: "12h" as const,
    attributes: {
      "gen_ai.provider.name": "openai",
      "gen_ai.request.model": price.model,
      "gen_ai.operation.name": "chat",
      "gen_ai.response.id": "r",
      "gen_ai.usage.input_tokens": 2,
      "gen_ai.usage.cache_read.input_tokens": 0,
      "gen_ai.usage.cache_write.input_tokens": 1,
      "gen_ai.usage.output_tokens": 1,
    },
  };

  const other = {
    spanId: "b",
    writeDuration: "5m" as const,
    attributes: { ...open.attributes, "gen_ai.provider.name": "anthropic" },
  };

  const trace = {
    traceId: "t",
    complete: true,
    version: "v0.1.0",
    date: price.from,
    missingCache: "refuse",
    prices: [price, standard],
  } as const;

  const free = {
    spanId: "free",
    attributes: {
      "gen_ai.provider.name": "anthropic",
      "gen_ai.operation.name": "chat",
      "gen_ai.response.id": "r",
    },
  };

  for (const missingResponse of ["refuse", "separate"] as const) {
    for (const agentTotals of ["inclusive", "unchecked"] as const) {
      for (const prices of [[], [price], [standard], [standard, price]]) {
        for (const layer of [
          other,
          { ...other, parentId: "a" },
          {
            ...other,
            attributes: {
              ...other.attributes,
              "gen_ai.usage.output_tokens": 42,
            },
          },
          {
            ...other,
            attributes: {
              ...other.attributes,
              "gen_ai.operation.name": "fetch_response",
            },
          },
          free,
          { ...free, parentId: "a" },
        ]) {
          const conflict = quoteTrace({
            ...trace,
            missingResponse,
            agentTotals,
            prices,
            spans: [open, layer],
            uncharged: layer.spanId === "free" ? ["free"] : [],
          });

          expect(Result.isFailure(conflict) && conflict.failure.reason).toBe(
            "ProviderConflict"
          );
          expect(
            Result.isFailure(conflict) && conflict.failure.message
          ).toContain("gen_ai.provider.name");
        }
      }
    }
  }

  const billed = quoteTrace({
    ...trace,
    spans: [
      open,
      {
        ...other,
        attributes: { ...other.attributes, "gen_ai.response.id": "another" },
      },
      {
        ...open,
        spanId: "c",
        attributes: { ...open.attributes, "openai.api.type": "responses" },
      },
    ],
  });

  expect(Result.isSuccess(billed) && billed.success.amount).toBe("163");

  const { "gen_ai.provider.name": _provider, ...unnamed } = open.attributes;

  const missing = quoteTrace({
    ...trace,
    spans: [{ ...open, attributes: unnamed }],
  });

  expect(Result.isFailure(missing) && missing.failure.call?.reason).toBe(
    "UnsupportedProvider"
  );

  for (const bad of [
    { ...open, writeDuration: "1h" as const },
    { ...other, writeDuration: "30m" as const },
    {
      ...open,
      attributes: { ...open.attributes, "openai.api.type": "chat_completions" },
    },
  ]) {
    const refusal = quoteTrace({ ...trace, spans: [bad] });
    expect(Result.isFailure(refusal) && refusal.failure.call?.reason).toBe(
      "DurationMismatch"
    );
  }
});

it("accepts either reported Chat text convention without billing any subset twice", () => {
  const request = (text_tokens: number) =>
    call(
      {
        ...chat(2, 0, 0, 50),
        completion_tokens_details: {
          text_tokens,
          reasoning_tokens: 7,
          rejected_prediction_tokens: 3,
          accepted_prediction_tokens: 4,
        },
      },
      "chat_completions"
    );

  for (const n of [40, 50]) {
    expect(result(request(n))).toMatchObject({ amount: "2520" });
  }

  for (const n of [39, 41, 43, 47, 51]) {
    expect(result(request(n))).toBe("ImpossibleCounts");
  }

  expect(
    result(
      call(
        { ...chat(1, 0, 0, 1), completion_tokens_details: { audio_tokens: 1 } },
        "chat_completions"
      )
    )
  ).toBe("AudioTokens");
});

it("charges ordinary writes without inventing a lifetime, based on the selected tariff", () => {
  const usage = response(5, 1, 3, 2);
  const req = call(usage);
  const normal = { ...standard, write: "fresh" as const };

  const split = (a: number, b: number) => ({
    ...req,
    prices: [normal],
    usage: {
      ...usage,
      input_tokens_details: {
        ...usage.input_tokens_details,
        cache_write_tokens_details: details(a, b),
      },
    },
  });

  for (const candidate of [
    { ...req, prices: [normal] },
    { ...req, prices: [normal], writeDuration: "30m" as const },
    {
      ...req,
      prices: [
        {
          ...standard,
          threshold: {
            above: 4,
            long: { fresh: 10, read: 1, output: 50, write: "fresh" as const },
          },
        },
      ],
    },
  ]) {
    expect(result(candidate)).toMatchObject({
      amount: "141",
      writeDuration: null,
      durationSource: "none",
    });
  }

  expect(result(split(2, 1))).toMatchObject({
    amount: "141",
    writeDuration: null,
    writeSplit: [
      { duration: "30m", tokens: 2 },
      { duration: "12h", tokens: 1 },
    ],
  });
  expect(result(split(2, 2))).toBe("ImpossibleCounts");
  expect(result({ ...req, prices: [normal], writeDuration: "5m" })).toBe(
    "DurationMismatch"
  );
  const long = { fresh: 10, read: 1, output: 50, write: { "12h": 1 } };
  const threshold = { above: 4, long };
  expect(result({ ...req, prices: [{ ...normal, threshold }] })).toBe(
    "UnknownDuration"
  );
  expect(
    result({
      ...req,
      prices: [{ ...standard, threshold }],
      writeDuration: "30m",
    })
  ).toBe("MissingWritePrice");
  expect(
    result({ ...raw(1, 0, 1, 0), prices: [{ ...price, write: "fresh" }] })
  ).toBe("InvalidRequest");
});

const withMetadata = (extra: Input["usage"]): Input => ({
  ...call({ ...attributes(1, 0, 0, 0), ...extra }, "gen_ai"),
  version: "v0.1.0",
});

it("keeps ordinary metadata unread but names risky span attributes", () => {
  const metadata = {
    "container.id": "private",
    "container.name": "private",
    "k8s.container.name": "private",
    "gen_ai.request.background": false,
    "user.frontier": "private",
    "host.geology": "private",
  };

  expect(result(withMetadata(metadata))).toMatchObject({
    unreadAttributes: Object.keys(metadata),
  });

  for (const key of [
    "gen_ai.request.background",
    "vendor.fedramp",
    "vendor.FedRAMP",
    "openai.response.service_tier",
    "gen_ai.usage.audio.output_tokens",
    "vendor.containers",
    "openai.container.id",
    "code_interpreter.container.id",
    "container.memory",
    "vendor.container.name",
    "gen_ai.usage.future_tokens",
    "cacheWriteTokens",
    "x.file_search",
    "x.private_inference",
    "x.regional_processing",
    "x.web_search",
    "x.code_execution",
    "x.batch",
    "billing.speed",
    "billing.service_tier",
    "x.usage",
  ]) {
    const refused = quote(withMetadata({ [key]: "PRIVATE" }));
    const message = Result.isFailure(refused) && refused.failure.message;
    expect(message).toContain(key);
    expect(message).not.toContain("PRIVATE");
  }
});

it("bounds and escapes untrusted field names in refusal messages", () => {
  const prefix = "x".repeat(80);
  const name = prefix + "hidden".repeat(900);
  const usage = response(1, 0, 0, 0);
  const invalid = { ...call(usage), [name]: "PRIVATE" };

  for (const request of [invalid, call({ ...usage, [name]: "PRIVATE" })]) {
    const failure = quote(request);
    const message = Result.isFailure(failure) && failure.failure.message;
    expect(message).toContain(prefix);
    expect(message).not.toContain("hidden");
    expect(message).not.toContain("PRIVATE");
  }

  const failure = quote(
    withMetadata({ "usage.\u202E\u2028\u2029": "PRIVATE" })
  );

  expect(Result.isFailure(failure) && failure.failure.message).toContain(
    "usage.\\u202e\\u2028\\u2029"
  );
});

it("names unsupported raw fields without returning values", () => {
  expect(result(call({ ...response(1, 0, 0, 0), new_charge: 0 }))).toBe(
    "InvalidUsage"
  );
  const topLevel = result(call({ ...response(1, 0, 0, 0), new_charge: null }));
  expect(isBill(topLevel) && topLevel.notReported).toContain("new_charge");
  const usage = response(1, 0, 0, 0);

  const nested = (extra: string | null) =>
    call({
      ...usage,
      input_tokens_details: { ...usage.input_tokens_details, extra },
    });

  const refusal = quote(nested("private"));
  expect(Result.isFailure(refusal) && refusal.failure.message).toContain(
    "input_tokens_details.extra"
  );
  expect(JSON.stringify(refusal)).not.toContain("private");
  const bill = result(nested(null));
  expect(isBill(bill) && bill.notReported).toContain(
    "input_tokens_details.extra"
  );

  for (const key of ["audio_tokens", "image_tokens"]) {
    expect(
      result(
        call(
          {
            ...chat(2, 0, 0, 0),
            prompt_tokens_details: {
              cached_tokens: 0,
              cache_write_tokens: 0,
              [key]: 1,
            },
          },
          "chat_completions"
        )
      )
    ).toBe(key === "audio_tokens" ? "AudioTokens" : "ImageTokens");
  }
});
