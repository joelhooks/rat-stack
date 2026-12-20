import { expect, it } from "@effect/vitest";
import { CurrentCaller } from "@rat-stack/capability/caller-surfaces";
import { Clock, Effect, Fiber, Layer, Result, Schema } from "effect";
import { TestClock } from "effect/testing";

import { BudgetRefusal, PacedCall } from "../src/audit.js";
import { RateLimited } from "../src/failures.js";
import { fakeNow, fakePost, makeFakeX } from "../src/fake.js";
import { XAudit, xPacingLayer, XSessions } from "../src/index.js";
import type { PacingBudget, XAuditRecord } from "../src/index.js";
import { XReader } from "../src/ports.js";
import { RecentSpanMillis, xPost, xReception } from "../src/reads.js";

const caller = "paced-fixture";

const dayMs = 86_400_000;

const minuteMs = 60_000;

const natural = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

const fixture = (budget: typeof PacingBudget.Type) => {
  const started: number[] = [];
  const audit: (typeof XAuditRecord.Type)[] = [];
  const fake = makeFakeX();

  const providerPost = Effect.fnUntraced(function* providerPost() {
    started.push(yield* Clock.currentTimeMillis);

    return fakePost;
  });

  const layer = Layer.mergeAll(
    xPacingLayer(budget),
    Layer.succeed(XReader, { ...fake.reader, post: providerPost }),
    Layer.succeed(XSessions, {
      find: Effect.fnUntraced(function* find(principal: string) {
        return yield* Effect.succeedSome({
          principalClass: "shitrat-session",
          principal,
        });
      }),
    }),
    Layer.succeed(XAudit, {
      record: Effect.fnUntraced(function* record(
        receipt: typeof XAuditRecord.Type
      ) {
        audit.push(receipt);
        yield* Effect.void;
      }),
    })
  );

  return { started, audit, layer };
};

const post = xPost({ id: fakePost.id });

const burst = Effect.fnUntraced(function* burst(
  count: number,
  advance: number
) {
  const pending = yield* Effect.forEach(
    Array.from({ length: count }),
    Effect.fnUntraced(function* attempt() {
      const start = yield* Clock.currentTimeMillis;
      const result = yield* Effect.result(post);
      const end = yield* Clock.currentTimeMillis;

      return { result, elapsed: end - start };
    }),
    { concurrency: "unbounded" }
  ).pipe(Effect.provideService(CurrentCaller, caller), Effect.forkChild);

  yield* TestClock.adjust(advance);

  return yield* Fiber.join(pending);
});

it.effect.prop(
  "a generated burst never dispatches more than the per-minute budget in any rolling minute",
  { perMinute: natural(2, 7), extra: natural(1, 4) },
  ({ perMinute, extra }) => {
    const { started, layer } = fixture({
      perMinute,
      perDay: 50,
      maxWaitMs: 3 * minuteMs,
    });

    const total = perMinute + extra;

    return Effect.gen(function* rollingMinute() {
      yield* TestClock.setTime(fakeNow);
      const attempts = yield* burst(total, 3 * minuteMs);

      expect(attempts.every(({ result }) => Result.isSuccess(result))).toBe(
        true
      );
      expect(started).toHaveLength(total);

      for (const start of started) {
        const inside = started.filter(
          (time) => start <= time && time < start + minuteMs
        );

        expect(inside.length).toBeLessThanOrEqual(perMinute);
      }
    }).pipe(Effect.provide(layer));
  },
  { arbitrary: { runs: 24 } }
);

it.effect.prop(
  "a generated burst settles within the configured pacing wait and audits local refusals without dispatching them",
  { maxWaitMs: natural(0, 3 * minuteMs), count: natural(5, 8) },
  ({ maxWaitMs, count }) => {
    const { started, audit, layer } = fixture({
      perMinute: 1,
      perDay: 30,
      maxWaitMs,
    });

    return Effect.gen(function* waitBound() {
      yield* TestClock.setTime(fakeNow);
      const attempts = yield* burst(count, count * minuteMs);
      const dispatched = 1 + Math.floor(maxWaitMs / minuteMs);

      const waits = Array.from(
        { length: dispatched },
        (_, index) => index * minuteMs
      );

      const resetAt = fakeNow + dispatched * minuteMs;

      expect(started).toEqual(waits.map((wait) => fakeNow + wait));

      for (const { elapsed, result } of attempts) {
        expect(elapsed).toBeLessThanOrEqual(maxWaitMs);

        if (Result.isFailure(result)) {
          expect(result.failure).toEqual(new RateLimited({ resetAt }));
        }
      }

      expect(
        audit.filter(({ outcome }) => outcome === "RateLimited")
      ).toMatchObject(
        Array.from({ length: count - dispatched }, () => ({
          caller,
          resultCount: 0,
          pacing: [BudgetRefusal.make({ resetAt })],
        }))
      );
      expect(audit.filter(({ outcome }) => outcome === "ok")).toMatchObject(
        waits.map((waitedMs) => ({
          caller,
          resultCount: 1,
          pacing: [PacedCall.make({ waitedMs })],
        }))
      );
    }).pipe(Effect.provide(layer));
  },
  { arbitrary: { runs: 24 } }
);

it.effect.prop(
  "a generated burst cannot exceed the daily budget, another caller is unaffected, and UTC midnight resets it",
  { perDay: natural(1, 8), extra: natural(1, 6) },
  ({ perDay, extra }) => {
    const { started, layer } = fixture({
      perMinute: minuteMs,
      perDay,
      maxWaitMs: 20,
    });

    return Effect.gen(function* dailyBudget() {
      yield* TestClock.setTime(fakeNow);
      const attempts = yield* burst(perDay + extra, 100);

      const refused = attempts.flatMap(({ result }) =>
        Result.isFailure(result) ? [result.failure] : []
      );

      const resetAt = fakeNow + dayMs;

      expect(started).toHaveLength(perDay);
      expect(refused).toHaveLength(extra);
      expect(refused).toMatchObject(
        Array.from({ length: extra }, () => new RateLimited({ resetAt }))
      );

      yield* post.pipe(Effect.provideService(CurrentCaller, "another-fixture"));
      expect(started).toHaveLength(perDay + 1);
      yield* TestClock.setTime(resetAt);
      yield* post.pipe(Effect.provideService(CurrentCaller, caller));
      expect(started.at(-1)).toBe(resetAt);
      expect(started).toHaveLength(perDay + 2);
    }).pipe(Effect.provide(layer));
  },
  { arbitrary: { runs: 24 } }
);

it.effect(
  "a compound read spends budget and emits evidence per provider call",
  () => {
    const { started, audit, layer } = fixture({
      perMinute: 30,
      perDay: 1,
      maxWaitMs: 5000,
    });

    return Effect.gen(function* compound() {
      yield* TestClock.setTime(fakeNow);

      const result = yield* Effect.flip(
        xReception({
          id: fakePost.id,
          domain: "example.test",
          since: fakeNow - RecentSpanMillis,
        })
      );

      expect(result).toEqual(new RateLimited({ resetAt: fakeNow + dayMs }));
      expect(started).toEqual([fakeNow]);
      expect(audit).toMatchObject([
        {
          action: "x_reception",
          outcome: "RateLimited",
          pacing: [
            PacedCall.make({ waitedMs: 0 }),
            BudgetRefusal.make({ resetAt: fakeNow + dayMs }),
          ],
        },
      ]);
    }).pipe(
      Effect.provideService(CurrentCaller, caller),
      Effect.provide(layer)
    );
  }
);
