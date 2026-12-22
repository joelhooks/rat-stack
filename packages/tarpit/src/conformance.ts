import { Clock, Effect, Match, Option, Schema } from "effect";

import { Canary } from "./canary.ts";
import type { CanaryFacts } from "./canary.ts";
import { DecoyPath } from "./decoys.ts";
import { AddressTrust, HitOutcome, TarpitStage } from "./ports.ts";
import type { TarpitHit } from "./ports.ts";
import type { ClientFacts } from "./tarpit.ts";

const Fixture = Schema.Struct({
  keyHex: Schema.NonEmptyString,
  nonce: Schema.Natural,
});

const RecordedHit = Schema.Struct({
  addressTrust: AddressTrust,
  day: Schema.Natural,
  decoy: DecoyPath,
  outcome: HitOutcome,
  planted: Schema.NullOr(Canary),
  returned: Schema.Array(Canary),
});

const Reply = Schema.Struct({
  contains: Schema.Array(Schema.String),
  contentType: Schema.String,
  omits: Schema.Array(Schema.String),
  status: Schema.Natural,
});

const Mint = Schema.TaggedStruct("Mint", {
  canary: Canary,
  expect: Schema.NonEmptyString,
  id: Schema.NonEmptyString,
});

const Read = Schema.TaggedStruct("Read", {
  expect: Schema.NullOr(Canary),
  id: Schema.NonEmptyString,
  text: Schema.String,
});

const Exchange = Schema.TaggedStruct("Request", {
  client: Schema.Struct({
    address: Schema.NullOr(Schema.String),
    addressTrust: AddressTrust,
    forwarded: Schema.Array(Schema.String),
  }),
  expect: Schema.Struct({
    hit: Schema.NullOr(RecordedHit),
    reply: Schema.NullOr(Reply),
  }),
  id: Schema.NonEmptyString,
  now: Schema.Natural,
  request: Schema.Struct({
    body: Schema.optionalKey(Schema.String),
    headers: Schema.Record(Schema.String, Schema.String),
    method: Schema.Literals(["GET", "HEAD", "POST", "PUT"]),
    path: Schema.String,
  }),
  stage: TarpitStage,
});

export const TarpitVector = Schema.Union([Mint, Read, Exchange]);

export const TarpitVectors = Schema.Struct({
  cases: Schema.NonEmptyArray(TarpitVector),
  fixture: Fixture,
  version: Schema.Literal(1),
});

export type TarpitFixture = typeof Fixture.Type;

export interface TarpitExchange {
  readonly hit: Option.Option<typeof TarpitHit.Type>;
  readonly reply: Option.Option<Response>;
}

export interface TarpitVectorAdapter<E, R> {
  readonly exchange: (
    stage: typeof TarpitStage.Type,
    request: Request,
    client: ClientFacts
  ) => Effect.Effect<TarpitExchange, E, R>;
  readonly mint: (canary: CanaryFacts) => Effect.Effect<string, E, R>;
  readonly read: (
    text: string
  ) => Effect.Effect<Option.Option<CanaryFacts>, E, R>;
}

const ORIGIN = "https://host.example.invalid";

const requiredHeaders = [
  ["cache-control", "no-store"],
  ["x-content-type-options", "nosniff"],
  ["x-robots-tag", "noindex, nofollow"],
] as const;

const MAX_BYTES = 8192;

const sameCanary = Schema.toEquivalence(Schema.NullOr(Canary));

const sameHit = Schema.toEquivalence(Schema.NullOr(RecordedHit));

const recorded = (hit: typeof TarpitHit.Type): typeof RecordedHit.Type => ({
  addressTrust: hit.addressTrust,
  day: hit.day,
  decoy: hit.decoy,
  outcome: hit.outcome,
  planted: Option.getOrNull(hit.planted),
  returned: hit.returned,
});

const replyFailures = Effect.fnUntraced(function* replyFailures(
  expected: typeof Reply.Type | null,
  reply: Option.Option<Response>
) {
  if (expected === null || Option.isNone(reply)) {
    return expected === null && Option.isNone(reply) ? [] : ["handled"];
  }

  const response = reply.value;
  const body = yield* Effect.promise(() => response.text());

  const checks: readonly (readonly [string, boolean])[] = [
    ["status", response.status === expected.status],
    [
      "contentType",
      response.headers.get("content-type") === expected.contentType,
    ],
    ["size", new TextEncoder().encode(body).length <= MAX_BYTES],
    ...requiredHeaders.map(
      ([name, value]) => [name, response.headers.get(name) === value] as const
    ),
    ...expected.contains.map(
      (text) => [`contains ${text}`, body.includes(text)] as const
    ),
    ...expected.omits.map(
      (text) => [`omits ${text}`, !body.includes(text)] as const
    ),
  ];

  return checks.flatMap(([name, passed]) => (passed ? [] : [name]));
});

const checkExchange = Effect.fnUntraced(function* checkExchange<E, R>(
  { client, expect, now, request, stage }: typeof Exchange.Type,
  adapter: TarpitVectorAdapter<E, R>
) {
  const clock = yield* Clock.Clock;

  const init: RequestInit = {
    headers: request.headers,
    method: request.method,
  };

  if (request.body !== undefined) {
    init.body = request.body;
  }

  const { hit, reply } = yield* adapter
    .exchange(stage, new Request(new URL(request.path, ORIGIN), init), {
      address: Option.fromNullOr(client.address),
      addressTrust: client.addressTrust,
      forwarded: client.forwarded,
    })
    .pipe(
      Effect.provideService(Clock.Clock, {
        currentTimeMillis: Effect.succeed(now),
        currentTimeMillisUnsafe: () => now,
        currentTimeNanos: clock.currentTimeNanos,
        currentTimeNanosUnsafe: clock.currentTimeNanosUnsafe.bind(clock),
        monotonicTimeNanos: clock.monotonicTimeNanos,
        monotonicTimeNanosUnsafe: clock.monotonicTimeNanosUnsafe.bind(clock),
        sleep: clock.sleep.bind(clock),
      })
    );

  const failures = yield* replyFailures(expect.reply, reply);

  return sameHit(Option.getOrNull(hit.pipe(Option.map(recorded))), expect.hit)
    ? failures
    : [...failures, "hit"];
});

const vectorFailures = <E, R>(
  vector: typeof TarpitVector.Type,
  adapter: TarpitVectorAdapter<E, R>
): Effect.Effect<readonly string[], E, R> =>
  Match.valueTags(vector, {
    Mint: ({ canary, expect }) =>
      adapter
        .mint(canary)
        .pipe(Effect.map((token) => (token === expect ? [] : ["token"]))),
    Read: ({ expect, text }) =>
      adapter
        .read(text)
        .pipe(
          Effect.map((canary) =>
            sameCanary(Option.getOrNull(canary), expect) ? [] : ["canary"]
          )
        ),
    Request: (exchange) => checkExchange(exchange, adapter),
  });

export const runTarpitVectors = Effect.fn("Tarpit.conformance.run")(
  function* runTarpitVectors<E, R, EOpen, ROpen>(
    { cases, fixture }: typeof TarpitVectors.Type,
    open: (
      fixture: TarpitFixture
    ) => Effect.Effect<TarpitVectorAdapter<E, R>, EOpen, ROpen>
  ) {
    const ids = new Set<string>();

    return yield* Effect.forEach(
      cases,
      Effect.fnUntraced(function* runVector(vector: typeof TarpitVector.Type) {
        const duplicate = ids.has(vector.id) ? ["duplicate id"] : [];
        ids.add(vector.id);

        const failures = yield* vectorFailures(vector, yield* open(fixture));

        return { failures: [...duplicate, ...failures], id: vector.id };
      }),
      { concurrency: 1 }
    );
  }
);
