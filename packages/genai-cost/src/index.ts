import { defineContract } from "@rat-stack/capability/contract";
import { implement } from "@rat-stack/capability/implement";
import { Effect, Result, Schema } from "effect";

import { CostRefused, Quote, Request, refuse } from "./schemas.js";
import type { Input, Rate } from "./schemas.js";
import { normalize } from "./usage.js";

export { CostRefused, Quote, Request } from "./schemas.js";

const decode = Schema.decodeUnknownResult(Request, {
  onExcessProperty: "error",
});

const select = ({ prices, provider, model, date }: Input) => {
  const latest = new Map<string, string>();
  let found: Rate | undefined;
  let known = false;

  for (const price of prices.toSorted((a, b) => a.from.localeCompare(b.from))) {
    if (price.from >= price.until) {
      return refuse(
        "InvalidInterval",
        "An interval has no days",
        "make `until` later than `from`"
      );
    }

    const key = JSON.stringify([price.provider, price.model]);

    if ((latest.get(key) ?? "") > price.from) {
      return refuse(
        "OverlappingPrices",
        "Two rates apply on the same day",
        "split `prices` into disjoint intervals per provider and model"
      );
    }

    latest.set(key, price.until);

    if (price.provider === provider && price.model === model) {
      known = true;

      if (price.from <= date && date < price.until) {
        found = price;
      }
    }
  }

  if (found) {
    return Result.succeed(found);
  }

  if (!known) {
    return refuse(
      "MissingPrice",
      "No rate matches this provider and model",
      "add a sourced entry to `prices`"
    );
  }

  return refuse(
    "DateOutsidePrices",
    "No rate applies on this day",
    "check `date` and the price intervals"
  );
};

export const quote = (
  value: Input
): Result.Result<typeof Quote.Type, CostRefused> =>
  Result.gen(function* calculateBill() {
    const parsed = decode(value);

    if (Result.isFailure(parsed)) {
      return yield* refuse(
        "InvalidRequest",
        "The request or price table is malformed",
        "check `Request` for dates, source URLs, whole rates and required fields"
      );
    }

    const usage = yield* normalize(parsed.success);
    const price = yield* select(parsed.success);

    const rate =
      usage.writeDuration === null ? 0 : price.write?.[usage.writeDuration];

    if (rate === undefined) {
      return yield* refuse(
        "MissingWritePrice",
        "No rate covers this cache duration",
        "add a matching `write` rate"
      );
    }

    const { fresh, read, write, output } = usage.buckets;

    const amount =
      BigInt(fresh) * BigInt(price.fresh) +
      BigInt(read) * BigInt(price.read) +
      BigInt(write) * BigInt(rate) +
      BigInt(output) * BigInt(price.output);

    return {
      ...usage,
      price,
      currency: price.currency,
      amount: amount.toString(),
      unit: "picounit" as const,
    };
  });

export const genAiCostContract = defineContract("gen_ai_cost", {
  annotations: { idempotent: true, readOnly: true },
  description:
    "Price one text inference in trillionths of the supplied currency using dated per-token rates.",
  input: Request,
  output: Quote,
  failure: CostRefused,
  http: { method: "POST", path: "/gen-ai/cost" },
});

export const genAiCost = implement(genAiCostContract, (input) =>
  Effect.fromResult(quote(input))
);
