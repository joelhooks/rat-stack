import { DateTime, Option, Result, Schema } from "effect";

export const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const Name = Schema.NonEmptyString.check(Schema.isTrimmed());

const Day = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u),
  Schema.makeFilter((day) => {
    const date = DateTime.make(`${day}T00:00:00Z`);

    return Option.isSome(date) && DateTime.formatIsoDateUtc(date.value) === day;
  })
);

const Duration = Schema.Literals(["5m", "1h", "30m", "12h"]);

const Writes = Schema.Union([
  Schema.Literal("fresh"),
  Schema.Struct({
    "30m": Schema.optionalKey(Count),
    "12h": Schema.optionalKey(Count),
    "5m": Schema.optionalKey(Count),
    "1h": Schema.optionalKey(Count),
  }),
]);

const Rates = {
  fresh: Count,
  read: Count,
  output: Count,
  write: Schema.optionalKey(Writes),
};

const Price = Schema.Struct({
  provider: Name,
  model: Name,
  currency: Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/u)),
  source: Schema.String.check(
    Schema.makeFilter((url) => /^https?:\/\//u.test(url) && URL.canParse(url))
  ),
  from: Day,
  until: Day,
  ...Rates,
  threshold: Schema.NullOr(
    Schema.Struct({
      above: Count,
      long: Schema.Struct({ ...Rates, write: Writes }),
    })
  ),
});

export type Rate = typeof Price.Type;

const Missing = Schema.Literals(["refuse", "zero"]);

export const Request = Schema.Struct({
  format: Schema.Literals([
    "anthropic",
    "gen_ai",
    "responses",
    "chat_completions",
  ]),
  version: Schema.String,
  provider: Name,
  model: Name,
  date: Day,
  missingCache: Missing,
  writeDuration: Schema.optionalKey(Duration),
  usage: Schema.Record(Schema.String, Schema.Unknown),
  prices: Schema.Array(Price),
});

export type Input = typeof Request.Type;

export const Quote = Schema.Struct({
  amount: Schema.String.check(Schema.isPattern(/^\d+$/u)),
  unit: Schema.Literal("picounit"),
  currency: Price.fields.currency,
  price: Price,
  rateSet: Schema.Literals(["short", "long"]),
  buckets: Schema.Struct({
    fresh: Count,
    read: Count,
    write: Count,
    output: Count,
  }),
  missingCache: Missing,
  assumedZero: Schema.Array(Schema.Literals(["read", "write"])),
  writeDuration: Schema.NullOr(Duration),
  writeSplit: Schema.optionalKey(
    Schema.Array(Schema.Struct({ duration: Duration, tokens: Count }))
  ),
  durationSource: Schema.Literals(["caller", "usage", "none"]),
  notReported: Schema.Array(Schema.String),
  unreadAttributes: Schema.Array(Schema.String),
  modelSource: Schema.Literals(["response", "request", "caller"]),
});

const Reason = Schema.Literals([
  "InvalidRequest",
  "UnknownVersion",
  "InvalidUsage",
  "MissingCacheCount",
  "ImpossibleCounts",
  "IdentityMismatch",
  "UnsupportedProvider",
  "Iterations",
  "FallbackCredit",
  "NotInference",
  "AudioTokens",
  "ImageTokens",
  "UnsupportedUsage",
  "UnknownDuration",
  "DurationMismatch",
  "ServiceTier",
  "Speed",
  "Region",
  "ServerTools",
  "WebSearch",
  "CodeExecution",
  "InvalidInterval",
  "OverlappingPrices",
  "MissingPrice",
  "DateOutsidePrices",
  "MissingWritePrice",
]);

export class CostRefused extends Schema.TaggedError<
  CostRefused,
  { readonly brand: unique symbol }
>()("CostRefused", { reason: Reason, message: Schema.String }) {}

export const refuse = (reason: typeof Reason.Type, why: string, fix: string) =>
  Result.fail(
    new CostRefused({
      reason,
      message: `Cost refused (${reason}). ${why}. Fix: ${fix}.`,
    })
  );
