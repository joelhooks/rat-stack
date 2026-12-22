import { Context, Effect, Layer, Option, Redacted, Ref } from "effect";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { DEFAULT_DAILY_LIMIT, DailyBudget } from "./budget.ts";
import type { BudgetLimits } from "./budget.ts";
import { CrawlerVerifier } from "./crawler.ts";
import { protectHttpApp } from "./http-app.ts";
import { CanaryHmacKey } from "./key.ts";
import { LedgerUnavailable } from "./ledger-unavailable.ts";
import { CanaryEventSink } from "./ports.ts";
import type { TarpitHit } from "./ports.ts";
import { mountTarpit } from "./tarpit.ts";
import type { TarpitOptions } from "./tarpit.ts";
import { DailyVisitorSalt } from "./visitor.ts";

export const FAKE_KEY_BYTES = Uint8Array.from(
  { length: 32 },
  (_, index) => index
);

export interface FakeLedgerState {
  readonly alarms: readonly { readonly day: number; readonly hits: number }[];
  readonly attempts: number;
  readonly available: boolean;
  readonly hits: readonly (typeof TarpitHit.Type)[];
}

const emptyLedger: FakeLedgerState = {
  alarms: [],
  attempts: 0,
  available: true,
  hits: [],
};

export class FakeLedger extends Context.Service<
  FakeLedger,
  Ref.Ref<FakeLedgerState>
>()("@rat-stack/tarpit/fake/FakeLedger") {
  static readonly layer = Layer.effect(FakeLedger, Ref.make(emptyLedger));
}

export const fakeSink = (alarmAt: number = DEFAULT_DAILY_LIMIT) =>
  Layer.effect(
    CanaryEventSink,
    Effect.gen(function* makeFakeSink() {
      const ledger = yield* FakeLedger;

      return CanaryEventSink.of({
        alarm: Effect.fn("CanaryEventSink.alarm")(function* alarm(day, hits) {
          yield* Ref.update(ledger, (state) => ({
            ...state,
            alarms: [...state.alarms, { day, hits }],
          }));
        }),
        record: Effect.fn("CanaryEventSink.record")(function* record(hit) {
          const state = yield* Ref.updateAndGet(ledger, (current) => ({
            ...current,
            attempts: current.attempts + 1,
            hits: current.available ? [...current.hits, hit] : current.hits,
          }));

          if (!state.available) {
            return yield* new LedgerUnavailable({
              cause: "The fake ledger is switched off.",
              operation: "record",
            });
          }

          const hits = state.hits.filter(({ day }) => day === hit.day).length;

          return { alarmWinner: hits === alarmAt, hits };
        }),
      });
    })
  );

export const fixedRandom = (byte = 7) =>
  Layer.succeed(
    SecureRandom.SecureRandom,
    SecureRandom.make((size) => new Uint8Array(size).fill(byte))
  );

export const fakeKey = CanaryHmacKey.fromBytes(
  Redacted.make(FAKE_KEY_BYTES)
).pipe(Layer.orDie);

export interface FakePortOptions extends BudgetLimits {
  readonly random?: Layer.Layer<SecureRandom.SecureRandom> | undefined;
}

export const fakePorts = ({
  dailyLimit = DEFAULT_DAILY_LIMIT,
  maxUnsettled,
  random = fixedRandom(),
}: FakePortOptions = {}) =>
  Layer.mergeAll(
    fakeKey,
    fakeSink(dailyLimit),
    CrawlerVerifier.bundled,
    DailyBudget.isolate({ dailyLimit, maxUnsettled }),
    DailyVisitorSalt.randomDaily
  ).pipe(
    Layer.provideMerge(FakeLedger.layer),
    Layer.provideMerge(Mac.layerWebCrypto),
    Layer.provideMerge(random)
  );

export const tarpit = Effect.fn("Tarpit.fake")(function* tarpit(
  options: TarpitOptions
) {
  const mounted = yield* mountTarpit(options).pipe(Effect.provide(fakePorts()));

  return protectHttpApp(mounted, {
    clientFacts: (request) => ({
      address: Option.fromUndefinedOr(request.headers["x-fake-address"]),
      addressTrust: "trusted",
      forwarded: [],
    }),
    inBackground: (effect) => effect,
  });
});
