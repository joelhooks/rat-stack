import { Arbitrary, Result, Schema } from "effect";

import { quote } from "../src/index.js";
import type { Input } from "../src/schemas.js";

export const price = {
  provider: "anthropic",
  model: "mock-alto",
  currency: "USD",
  source: "https://example.org/mock",
  from: "2026-01-01",
  until: "2027-01-01",
  threshold: null,
  fresh: 10,
  read: 1,
  write: { "5m": 12, "1h": 20 },
  output: 50,
};

export const raw = (
  input: number,
  read: number,
  write: number,
  output: number
): Input => ({
  format: "anthropic",
  version: "2026-10-21",
  provider: price.provider,
  model: price.model,
  date: price.from,
  prices: [price],
  missingCache: "refuse",
  usage: {
    input_tokens: input,
    cache_read_input_tokens: read,
    cache_creation_input_tokens: write,
    output_tokens: output,
    cache_creation: {
      ephemeral_5m_input_tokens: write,
      ephemeral_1h_input_tokens: 0,
    },
  },
});

export const span = (
  input: number,
  read: number,
  write: number,
  output: number
): Input => ({
  ...raw(input, read, write, output),
  format: "gen_ai",
  version: "v0.1.0",
  writeDuration: "5m",
  usage: {
    "gen_ai.operation.name": "chat",
    "gen_ai.provider.name": "anthropic",
    "gen_ai.request.model": price.model,
    "gen_ai.usage.input_tokens": input,
    "gen_ai.usage.cache_read.input_tokens": read,
    "gen_ai.usage.cache_write.input_tokens": write,
    "gen_ai.usage.output_tokens": output,
  },
});

export const result = (value: Input) =>
  Result.match(quote(value), {
    onSuccess: (bill) => bill,
    onFailure: (error) => error.reason,
  });

export const count = Arbitrary.schema(
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000_000 }))
);
