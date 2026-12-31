import { expect, it } from "@effect/vitest";
import { Clock, Deferred, Effect, Option } from "effect";
import { TestClock } from "effect/testing";

import { Caller } from "../src/contracts.js";
import { sameTurn } from "../src/speculative-recall.js";
import { batch, call, listen, turn } from "./fixture.js";

it("requires exact punctuation for playout even when the prewarm key matches", () => {
  for (const suffix of [".", "?", "!"]) {
    const punctuated = { ...turn, text: turn.text + suffix };
    expect(sameTurn(turn, punctuated)).toBe(false);
    expect(sameTurn(punctuated, turn)).toBe(false);
    expect(sameTurn(punctuated, punctuated)).toBe(true);
  }
});

it.effect(
  "debounces changing partials, reuses exact revisions, and expires the result",
  () =>
    Effect.gen(function* reuse() {
      const { studio, session } = yield* listen({
        notes: ["dry"],
        beforeLookup: Effect.sleep(8),
      });

      expect((yield* session.recallResult(turn)).reason).toBe("not-started");
      yield* session.prewarm({ ...turn, text: "Check" });
      expect((yield* session.recallResult(turn)).reason).toBe("mismatch");
      yield* TestClock.adjust(19);
      yield* session.prewarm(turn);
      yield* TestClock.adjust(19);
      expect(studio.queries).toEqual([]);
      yield* session.prewarm({ ...turn, text: "CHECK  THE FORECAST." });
      expect((yield* session.recallResult(turn)).reason).toBe("pending");
      yield* TestClock.adjust(9);
      expect(studio.queries).toEqual(["check the forecast"]);
      expect(
        yield* session.recall({ ...turn, text: "Check the forecast?" })
      ).toEqual(Option.some({ notes: ["dry"], elapsed: 8 }));
      expect(yield* session.recall({ ...turn, revision: "r2" })).toEqual(
        Option.none()
      );
      expect(yield* session.recall({ ...turn, text: "Check" })).toEqual(
        Option.none()
      );
      expect(sameTurn(turn, { ...turn, text: `${turn.text} tomorrow` })).toBe(
        false
      );
      yield* TestClock.adjust(101);
      expect((yield* session.recallResult(turn)).reason).toBe("expired");
      expect(yield* session.recall(turn)).toEqual(Option.none());
      yield* session.prewarm(turn);
      yield* TestClock.adjust(30);
      expect(studio.queries).toHaveLength(2);
    })
);

it.effect(
  "retries the same key after a failed read instead of remembering an outage",
  () =>
    Effect.gen(function* retry() {
      const { studio, session } = yield* listen({ notes: ["rain"] });
      studio.setAvailable(false);
      yield* session.prewarm(turn);
      yield* TestClock.adjust(21);
      expect(yield* session.recall(turn)).toEqual(Option.none());
      expect((yield* session.recallResult(turn)).reason).toBe("unavailable");
      studio.setAvailable(true);
      yield* session.prewarm(turn);
      yield* TestClock.adjust(21);
      expect(studio.queries).toHaveLength(2);
      expect(yield* session.recall(turn)).toEqual(
        Option.some({ notes: ["rain"], elapsed: 0 })
      );
    })
);

it.effect(
  "a crashed lookup reports unavailable and the next lookup can succeed",
  () =>
    Effect.gen(function* crashed() {
      let first = true;

      const { session, studio } = yield* listen({
        beforeLookup: Effect.suspend(() => {
          if (!first) {
            return Effect.void;
          }

          first = false;

          return Effect.die("Lookup crashed");
        }),
        notes: ["example"],
      });

      yield* session.prewarm(turn);
      yield* TestClock.adjust(21);
      expect((yield* session.recallResult(turn)).reason).toBe("unavailable");
      yield* session.prewarm(turn);
      yield* TestClock.adjust(21);
      expect((yield* session.recallResult(turn)).reason).toBe("hit");
      expect(studio.queries).toHaveLength(2);
    })
);

it.effect(
  "loss during lookup permanently revokes access even if the transport returns",
  () =>
    Effect.gen(function* disconnected() {
      const { studio, session } = yield* listen({
        notes: ["dry"],
        beforeLookup: Effect.sleep(10),
      });

      yield* session.prewarm(turn);
      yield* TestClock.adjust(21);
      studio.disconnect();
      yield* TestClock.adjust(10);
      studio.reconnect();
      expect((yield* session.recallResult(turn)).reason).toBe("disconnected");
      expect(session.status().verified).toBe(false);
      expect(yield* session.recall(turn)).toEqual(Option.none());
      yield* session.prewarm({ ...turn, revision: "r2" });
      yield* TestClock.adjust(31);
      expect(studio.queries).toEqual(["check the forecast"]);
      expect(yield* Effect.flip(session.prepare(turn))).toMatchObject({
        reason: "closed",
      });
      expect(session.status().phase).toBe("listening");
      yield* session.close();
      expect(session.status().phase).toBe("closed");
    })
);

it.effect(
  "starts matching generation without waiting for memory and interrupts the read on commit",
  () =>
    Effect.gen(function* race() {
      const stopped = yield* Deferred.make<boolean>();

      const { session, studio } = yield* listen({
        beforeLookup: Effect.never.pipe(
          Effect.ensuring(Deferred.succeed(stopped, true))
        ),
      });

      yield* session.prewarm(turn);
      yield* TestClock.adjust(20);
      expect(studio.queries).toHaveLength(1);
      const now = yield* Clock.currentTimeMillis;
      const id = yield* session.prepare(turn);
      yield* session.push(id, batch(1));
      expect(yield* session.recall(turn)).toEqual(Option.none());
      yield* session.commit(id, turn);
      yield* Deferred.await(stopped);
      expect(yield* Clock.currentTimeMillis).toBe(now);
      yield* TestClock.adjust(1);
      expect(studio.frames).toHaveLength(1);
    })
);

it.effect(
  "forgets the prior turn on barge-in and cancels pending timers at call close",
  () =>
    Effect.gen(function* cleanup() {
      const { session, studio } = yield* listen({ notes: ["dry"] });
      yield* session.prewarm(turn);
      yield* TestClock.adjust(21);
      const id = yield* session.prepare(turn);
      yield* session.interrupt(id);
      expect(yield* session.recall(turn)).toEqual(Option.none());
      yield* session.prewarm(turn);
      yield* session.close();
      yield* TestClock.adjust(1000);
      expect(studio.queries).toHaveLength(1);
      expect(session.status()).toMatchObject({
        verified: false,
        phase: "closed",
      });
    })
);

it.effect(
  "never queries memory or directs avatar packets for guests or inbound caller ID",
  () =>
    Effect.gen(function* privacy() {
      for (const caller of [
        Caller.cases.Guest.make({}),
        Caller.cases.Sip.make({ caller: "caller_a", direction: "inbound" }),
      ]) {
        const { session, studio } = yield* listen({}, { ...call, caller });
        yield* session.prewarm(turn);
        expect((yield* session.recallResult(turn)).reason).toBe("unverified");
        yield* TestClock.adjust(30);
        const id = yield* session.prepare(turn);
        yield* session.push(id, batch(1));
        yield* session.commit(id, turn);
        yield* TestClock.adjust(1);
        expect(studio.frames).toHaveLength(1);
        expect(studio.queries).toEqual([]);
        expect(studio.affects).toEqual([]);
        expect(studio.lips).toEqual([]);
      }
    })
);
