import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  DateTime,
  Effect,
  Exit,
  Formatter,
  Layer,
  Option,
  Predicate,
  Ref,
  Schema,
} from "effect";
import * as Hex from "effect/encoding/Hex";
import * as TestClock from "effect/testing/TestClock";

import { mintCanary } from "../src/canary.ts";
import { FakeLedger, fakePorts } from "../src/fake.ts";
import { purgeLedger, sqlEventSink } from "../src/ledger-sql.ts";
import { CanaryEventSink, TarpitHit } from "../src/ports.ts";
import { epochDay, webCryptoLayer } from "../src/tarpit.ts";
import { DailyVisitorSalt, visitorHash } from "../src/visitor.ts";
import {
  DAY_MILLIS,
  START_DAY,
  askAndSettle,
  freshPorts,
  hostRequest,
  mount,
  recordTelemetry,
  visitor,
} from "./fixtures/host.ts";
import { openSqliteLedger } from "./fixtures/sqlite-ledger.ts";

const encodeHits = Schema.encodeSync(
  Schema.fromJsonString(Schema.Array(TarpitHit))
);

const secrets = {
  address: "198.51.100.77",
  agent: "SentinelAgent/9.9",
  body: "sentinel-body-value",
  forwarded: "203.0.113.200",
  header: "sentinel-header-value",
  query: "sentinel-query-value",
};

const sentinelRequest = (token: string) =>
  hostRequest(`/v1/sys/unseal?q=${secrets.query}`, {
    body: `${secrets.body} ${token}`,
    headers: {
      authorization: `Bearer ${secrets.header}`,
      "user-agent": secrets.agent,
      "x-vault-token": token,
    },
    method: "POST",
  });

it.effect("no address, agent, header, query or body reaches telemetry", () => {
  const { layer, logs, spans } = recordTelemetry();

  return Effect.gen(function* sweepTelemetry() {
    const tarpit = yield* mount();
    const token = yield* mintCanary({ day: 19_999, kind: "ops", nonce: 41 });

    const client = {
      address: Option.some(secrets.address),
      addressTrust: "untrusted" as const,
      forwarded: [secrets.forwarded],
    };

    yield* askAndSettle(tarpit, sentinelRequest(token), client);

    const ledger = yield* FakeLedger;
    yield* Ref.update(ledger, (state) => ({ ...state, available: false }));
    yield* askAndSettle(tarpit, sentinelRequest(token), client);

    const { hits } = yield* Ref.get(ledger);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.returned).toEqual([
      { day: 19_999, kind: "ops", nonce: 41 },
    ]);
    expect(logs).toHaveLength(1);

    const exported = Formatter.format([
      encodeHits(hits),
      logs,
      spans.map(({ attributes, events, name, status }) => [
        name,
        [...attributes],
        events,
        status,
      ]),
    ]);

    expect(exported).toContain("LedgerUnavailable");

    for (const secret of [...Object.values(secrets), token]) {
      expect(exported).not.toContain(secret);
    }
  }).pipe(Effect.provide(Layer.fresh(Layer.merge(fakePorts(), layer))));
});

it.effect(
  "spans keep fixed names, exact reasons and a failed settlement",
  () => {
    const { layer, spans } = recordTelemetry();

    return Effect.gen(function* spanContract() {
      const tarpit = yield* mount();
      const ledger = yield* FakeLedger;
      spans.length = 0;

      yield* askAndSettle(tarpit, hostRequest("/.env"));
      yield* askAndSettle(tarpit, hostRequest("/internal/archive"));
      yield* askAndSettle(tarpit, hostRequest("/internal/archive?ref=forged"));
      yield* askAndSettle(tarpit, hostRequest("/.env"), {
        ...visitor,
        address: Option.some("66.249.66.1"),
      });
      yield* Ref.update(ledger, (state) => ({ ...state, available: false }));
      yield* askAndSettle(tarpit, hostRequest("/.git/HEAD"));
      yield* askAndSettle(tarpit, hostRequest("/.git/HEAD"));
      yield* tarpit.handle(hostRequest("/about"), visitor);

      const named = (name: string) =>
        spans.filter((span) => span.name === name);

      const handled = named("Tarpit.handle");
      const settled = named("Tarpit.settle");

      expect(
        handled.map(({ attributes }) => [
          attributes.get("tarpit.decoy"),
          attributes.get("tarpit.stage"),
          attributes.get("tarpit.reason"),
        ])
      ).toEqual([
        ["/.env", "game", "decoy"],
        ["/internal/archive", "game", "maze"],
        ["/internal/archive", "game", "refused"],
        ["/.env", "game", "crawler"],
        ["/.git/HEAD", "game", "decoy"],
        ["/.git/HEAD", "game", "budget-closed"],
      ]);

      expect(settled).toHaveLength(4);
      expect(settled.every(({ parent }) => Option.isNone(parent))).toBe(true);
      expect(settled.map(({ links }) => links[0]?.span.spanId)).toEqual(
        [0, 1, 2, 4].map((index) => handled[index]?.spanId)
      );
      expect(
        settled.map(({ status }) =>
          Predicate.isTagged(status, "Ended") && Exit.isFailure(status.exit)
            ? "failed"
            : "settled"
        )
      ).toEqual(["settled", "settled", "settled", "failed"]);
    }).pipe(
      Effect.withSpan("Host.request"),

      Effect.provide(
        Layer.fresh(Layer.merge(fakePorts({ maxUnsettled: 1 }), layer))
      )
    );
  }
);

const hashOn = (address: string, day: number) =>
  visitorHash(Option.some(address), day).pipe(Effect.map(Option.getOrThrow));

it.effect("a visitor hash changes every day and is lost with its salt", () =>
  Effect.gen(function* dailyHash() {
    const today = yield* hashOn("2001:db8:1:2:aaaa::1", START_DAY);

    expect(today).toMatch(/^[\da-f]{24}$/u);
    expect(yield* hashOn("2001:db8:1:2:bbbb::9", START_DAY)).toBe(today);
    expect(yield* hashOn("2001:db8:1:3::1", START_DAY)).not.toBe(today);
    expect(yield* hashOn("2001:db8:1:2:aaaa::1", START_DAY + 1)).not.toBe(
      today
    );
    expect(yield* hashOn("::ffff:203.0.113.9", START_DAY + 1)).toBe(
      yield* hashOn("203.0.113.9", START_DAY + 1)
    );
    expect(yield* visitorHash(Option.some("unknown"), START_DAY)).toEqual(
      Option.none()
    );
  }).pipe(freshPorts())
);

it.effect.prop(
  "a long-lived isolate draws a new random salt for each UTC date and never returns an old one",
  {
    offsets: Schema.Array(
      Schema.Int.check(
        Schema.isBetween({ maximum: 3 * DAY_MILLIS, minimum: 0 })
      )
    ).check(Schema.isMinLength(2), Schema.isMaxLength(12)),
  },
  ({ offsets }) =>
    Effect.gen(function* rotation() {
      const salts = yield* DailyVisitorSalt;
      const drawn = new Map<string, { day: number; salt: string }>();

      const times = offsets
        .map((offset) => START_DAY * DAY_MILLIS + offset)
        .toSorted((left, right) => left - right);

      for (const millis of times) {
        const utcDate = DateTime.formatIsoDateUtc(DateTime.makeUnsafe(millis));
        const day = epochDay(millis);
        const salt = Hex.encode(yield* salts.forDay(day));

        expect(salt).toBe(drawn.get(utcDate)?.salt ?? salt);
        drawn.set(utcDate, { day, salt });
      }

      const seen = [...drawn.values()];
      expect(new Set(seen.map(({ salt }) => salt)).size).toBe(seen.length);

      for (const { day, salt } of seen.slice(0, -1)) {
        expect(Hex.encode(yield* salts.forDay(day))).not.toBe(salt);
      }
    }).pipe(
      Effect.provide(
        Layer.fresh(
          DailyVisitorSalt.randomDaily.pipe(Layer.provide(webCryptoLayer))
        )
      )
    )
);

const hashIn = (salt: Layer.Layer<DailyVisitorSalt>) =>
  visitorHash(visitor.address, START_DAY).pipe(
    Effect.provide(Layer.fresh(Layer.merge(fakePorts(), salt)))
  );

const salted = (byte: number) =>
  Layer.succeed(
    DailyVisitorSalt,
    DailyVisitorSalt.of({
      forDay: Effect.fnUntraced(function* forDay(_day) {
        return yield* Effect.succeed(new Uint8Array(32).fill(byte));
      }),
      mode: "random-daily",
    })
  );

it.effect(
  "two isolates cannot link a visitor unless the host opts into key-derived hashes",
  () =>
    Effect.gen(function* linkability() {
      expect(yield* hashIn(salted(1))).not.toEqual(yield* hashIn(salted(2)));
      expect(yield* hashIn(DailyVisitorSalt.keyDerived)).toEqual(
        yield* hashIn(DailyVisitorSalt.keyDerived)
      );
    })
);

it.layer(NodeServices.layer)("ledger retention", (test) => {
  test.effect("the purge deletes hits after 30 days and not before", () =>
    Effect.gen(function* retention() {
      yield* TestClock.setTime(START_DAY * DAY_MILLIS + 5000);
      const { query, sql } = yield* openSqliteLedger();

      const sink = sqlEventSink(sql, {
        alarmAt: 5000,
        onAlarm: () => Effect.void,
      });

      const tarpit = yield* mount().pipe(
        Effect.provideService(CanaryEventSink, sink)
      );

      yield* askAndSettle(tarpit, hostRequest("/.env"));

      const remaining = Effect.gen(function* remaining() {
        yield* purgeLedger(sql);

        return yield* query(
          "select (select count(*) from tarpit_hit) as hits, (select count(*) from tarpit_day) as days"
        );
      });

      yield* TestClock.adjust("30 days");
      expect(yield* remaining).toEqual([{ days: 1, hits: 1 }]);

      yield* TestClock.adjust("1 milli");
      expect(yield* remaining).toEqual([{ days: 1, hits: 0 }]);

      yield* TestClock.adjust("1 day");
      expect(yield* remaining).toEqual([{ days: 0, hits: 0 }]);
    }).pipe(freshPorts())
  );
});
