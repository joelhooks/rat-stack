import { Result, Schema } from "effect";

import { malformed, Request, refuse } from "./schemas.js";
import type { CostRefused, Input, Quote, Rate } from "./schemas.js";
import { duration, normalize } from "./usage.js";

const decode = Schema.decodeUnknownResult(Request, {
  onExcessProperty: "error",
});

const identity = (provider: string, model: string) =>
  JSON.stringify([provider, model]);

export const ratesOn = ({ prices, date }: Pick<Input, "prices" | "date">) => {
  const latest = new Map<string, string>();
  const active = new Map<string, Rate>();

  for (const price of prices.toSorted((a, b) => a.from.localeCompare(b.from))) {
    if (
      price.provider !== "openai" &&
      (price.write === "fresh" || price.threshold?.long.write === "fresh")
    ) {
      return refuse(
        "InvalidRequest",
        "Only OpenAI supports an explicit normal-input write policy",
        "supply duration-specific `write` rates"
      );
    }

    if (price.from >= price.until) {
      return refuse(
        "InvalidInterval",
        "An interval has no days",
        "make `until` later than `from`"
      );
    }

    const key = identity(price.provider, price.model);

    if ((latest.get(key) ?? "") > price.from) {
      return refuse(
        "OverlappingPrices",
        "Two rates apply on the same day",
        "split `prices` into disjoint intervals per provider and model"
      );
    }

    latest.set(key, price.until);

    if (price.from <= date && date < price.until) {
      active.set(key, price);
    }
  }

  return Result.succeed((provider: string, model: string) => {
    const key = identity(provider, model);
    const found = active.get(key);

    if (found) {
      return Result.succeed(found);
    }

    if (!latest.has(key)) {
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
  });
};

const writeAmount = (
  applied: Pick<Rate, "fresh" | "write">,
  write: number,
  timing: Result.Result.Success<ReturnType<typeof duration>>
) => {
  if (applied.write === "fresh") {
    return Result.succeed(BigInt(write) * BigInt(applied.fresh));
  }

  const single =
    timing.writeDuration === null
      ? []
      : [{ duration: timing.writeDuration, tokens: write }];

  const parts = "writeSplit" in timing ? timing.writeSplit : single;

  let writes = 0n;

  for (const part of parts) {
    const rate = applied.write?.[part.duration];

    if (rate === undefined) {
      return refuse(
        "MissingWritePrice",
        "No rate covers this cache duration",
        "add a matching `write` rate"
      );
    }

    writes += BigInt(part.tokens) * BigInt(rate);
  }

  return Result.succeed(writes);
};

export const quoteAt = (
  value: Input,
  rates?: ReturnType<typeof ratesOn>
): Result.Result<typeof Quote.Type, CostRefused> =>
  Result.gen(function* calculateBill() {
    const parsed = decode(value);

    if (Result.isFailure(parsed)) {
      return yield* refuse(
        "InvalidRequest",
        malformed(parsed.failure),
        "check `Request` for dates, source URLs, whole rates and required fields"
      );
    }

    const { split, ...usage } = yield* normalize(parsed.success);
    const select = yield* rates ?? ratesOn(parsed.success);
    const price = yield* select(parsed.success.provider, parsed.success.model);

    const { fresh, read, write, output } = usage.buckets;

    const long =
      price.threshold !== null && fresh + read + write > price.threshold.above
        ? price.threshold.long
        : null;

    const applied = long ?? price;

    const timing = yield* duration(
      split,
      write,
      parsed.success,
      applied.write === "fresh"
    );

    const writes = yield* writeAmount(applied, write, timing);

    const amount =
      BigInt(fresh) * BigInt(applied.fresh) +
      BigInt(read) * BigInt(applied.read) +
      writes +
      BigInt(output) * BigInt(applied.output);

    return {
      ...usage,
      ...timing,
      price,
      rateSet: long ? ("long" as const) : ("short" as const),
      currency: price.currency,
      amount: amount.toString(),
      unit: "picounit" as const,
    };
  });

export const quote = (value: Input) => quoteAt(value);
