import { once } from "node:events";

import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import { Duration, Effect, Fiber } from "effect";
import type { FetchImplementation } from "jose";
import { vi } from "vitest";

import {
  IdentityRefused,
  IssuerKeysUnavailable,
  vercelKeys,
} from "../src/index.ts";
import { publicKeySet, signToken } from "./fixtures/issuer.ts";
import { nowSeconds, vercel } from "./fixtures/profiles.ts";

const { claims, identify } = vercel;

const longLived = { ...claims, exp: nowSeconds + 100_000 };

const good = signToken("RS256", longLived);

const madeUp = signToken("RS256", longLived, "made-up");

const unknownKey = new IdentityRefused({
  reason: "unknown-key",
  stage: "token",
});

const unavailable = (reason: IssuerKeysUnavailable["reason"]) =>
  new IssuerKeysUnavailable({ reason, stage: "keys" });

const pass = (time: Duration.Duration) =>
  Effect.sync(() => {
    vi.advanceTimersByTime(Duration.toMillis(time));
  });

const just = (time: Duration.Duration, change: number) =>
  Duration.millis(Duration.toMillis(time) + change);

type Reply = "abandoned" | "down" | "empty" | "held" | "slow" | "up";

const issuer = (first: Reply = "up") => {
  const state = { asked: 0, reply: first };
  const gate = new EventTarget();

  const answer: Record<Reply, () => Promise<Response>> = {
    abandoned: () =>
      once(new EventTarget(), "never").then(() => new Response(null)),
    down: () => Promise.resolve(new Response("down", { status: 500 })),
    empty: () => Promise.resolve(Response.json({ keys: [] })),
    held: () =>
      once(gate, "open").then(([event]) => {
        if (event instanceof CustomEvent && event.detail instanceof Error) {
          throw event.detail;
        }

        return Response.json({ keys: [] });
      }),
    slow: () =>
      once(AbortSignal.timeout(40), "abort").then(() =>
        Response.json(publicKeySet)
      ),
    up: () => Promise.resolve(Response.json(publicKeySet)),
  };

  const fetchKeys: FetchImplementation = () => {
    state.asked += 1;

    return answer[state.reply]();
  };

  const keys = vercelKeys("synthetic-team", fetchKeys);

  return {
    finish: (detail?: Error) =>
      Effect.sync(() => {
        gate.dispatchEvent(new CustomEvent("open", { detail }));
      }),
    state,
    askedFor: (count: number) =>
      Effect.promise(() =>
        vi.waitFor(() => {
          expect(state.asked).toBe(count);
        })
      ),
    try: (token: Effect.Effect<string>) =>
      token.pipe(
        Effect.flatMap((text) => identify(text, keys)),
        Effect.match({ onFailure: (fault) => fault, onSuccess: () => "in" })
      ),
  };
};

const at = (count: number) =>
  Array.from({ length: count }, (_, index) => index);

beforeEach(() => {
  vi.useFakeTimers({ now: nowSeconds * 1000, toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("strangers can't make us ask the issuer again and again", () => {
  it.live("a crowd with made-up keys shares one fetch per cooldown", () =>
    Effect.gen(function* crowd() {
      const target = issuer();
      expect(yield* target.try(good)).toBe("in");

      const rush = Effect.forEach(at(200), () => target.try(madeUp), {
        concurrency: "unbounded",
      });

      for (const answer of yield* rush) {
        expect(answer).toEqual(unknownKey);
      }

      expect(target.state.asked).toBe(1);

      yield* pass(just(Duration.seconds(30), -1));
      yield* rush;
      expect(target.state.asked).toBe(1);

      yield* pass(Duration.millis(1));

      for (const answer of yield* rush) {
        expect(answer).toEqual(unknownKey);
      }

      expect(target.state.asked).toBe(2);
    })
  );

  it.live("one after another gets no further, issuer up or down", () =>
    Effect.gen(function* queue() {
      for (const reply of ["up", "down", "empty"] as const) {
        const target = issuer(reply);
        yield* Effect.forEach(at(50), () => target.try(madeUp));
        expect(target.state.asked, reply).toBe(1);
      }
    })
  );

  it.live("a failed fetch starts the cooldown too", () =>
    Effect.gen(function* failed() {
      const target = issuer();
      yield* target.try(good);
      target.state.reply = "down";
      yield* pass(Duration.seconds(30));

      yield* Effect.forEach(at(20), () => target.try(madeUp));
      expect(target.state.asked).toBe(2);
      expect(yield* target.try(good)).toBe("in");
    })
  );
});

describe("a real caller still gets in", () => {
  it.live("a crowd on a cold start waits for one fetch", () =>
    Effect.gen(function* cold() {
      const target = issuer("slow");
      const signed = Effect.succeed(yield* good);

      const answers = yield* Effect.forEach(at(50), () => target.try(signed), {
        concurrency: "unbounded",
      });

      expect(new Set(answers)).toEqual(new Set(["in"]));
      expect(target.state.asked).toBe(1);
    })
  );

  it.live("a new key works after the cooldown", () =>
    Effect.gen(function* rotated() {
      const target = issuer("empty");
      expect(yield* target.try(good)).toEqual(unknownKey);
      target.state.reply = "up";
      yield* pass(just(Duration.seconds(30), -1));
      expect(yield* target.try(good)).toEqual(unknownKey);
      yield* pass(Duration.millis(1));
      expect(yield* target.try(good)).toBe("in");
    })
  );

  it.live("keys are read again once they are no longer fresh", () =>
    Effect.gen(function* aged() {
      const target = issuer();
      yield* target.try(good);
      yield* pass(just(Duration.minutes(10), -1));
      expect(yield* target.try(good)).toBe("in");
      expect(target.state.asked).toBe(1);
      yield* pass(Duration.millis(1));
      expect(yield* target.try(good)).toBe("in");
      expect(target.state.asked).toBe(2);
    })
  );

  it.live("old keys carry an outage for an hour, and no longer", () =>
    Effect.gen(function* outage() {
      const target = issuer();
      yield* target.try(good);
      target.state.reply = "down";
      yield* pass(Duration.minutes(59));
      expect(yield* target.try(good)).toBe("in");
      yield* pass(Duration.minutes(1));
      expect(yield* target.try(good)).toEqual(unavailable("unreachable"));
    })
  );

  it.live("without keys, a failure is forgotten 5 seconds after it", () =>
    Effect.gen(function* blip() {
      const target = issuer("down");
      expect(yield* target.try(good)).toEqual(unavailable("unreachable"));
      target.state.reply = "up";
      yield* pass(just(Duration.seconds(5), -1));
      expect(yield* target.try(good)).toEqual(unavailable("unreachable"));
      expect(target.state.asked).toBe(1);
      yield* pass(Duration.millis(1));
      expect(yield* target.try(good)).toBe("in");
      expect(target.state.asked).toBe(2);
    })
  );

  it.live("an issuer that hangs costs everyone one wait, not one each", () =>
    Effect.gen(function* hangs() {
      const limit = vi.spyOn(AbortSignal, "timeout");
      const target = issuer("held");

      const waiting = yield* Effect.forkChild(
        Effect.forEach(at(20), () => target.try(good), {
          concurrency: "unbounded",
        })
      );

      yield* target.askedFor(1);
      expect(limit).toHaveBeenLastCalledWith(4000);
      yield* pass(Duration.seconds(4));
      yield* target.finish(new DOMException("too slow", "TimeoutError"));

      for (const answer of yield* Fiber.join(waiting)) {
        expect(answer).toEqual(unavailable("timeout"));
      }

      yield* pass(just(Duration.seconds(5), -1));
      expect(yield* target.try(good)).toEqual(unavailable("timeout"));
      expect(target.state.asked).toBe(1);
      limit.mockRestore();
    })
  );

  it.live("a fetch that was overtaken changes nothing when it ends", () =>
    Effect.gen(function* overtaken() {
      for (const late of [undefined, new TypeError("late")]) {
        const target = issuer("held");
        const first = yield* Effect.forkChild(target.try(good));
        yield* target.askedFor(1);

        target.state.reply = "up";
        yield* pass(Duration.seconds(5));
        expect(yield* target.try(good)).toBe("in");
        expect(target.state.asked).toBe(2);

        yield* target.finish(late);
        yield* Fiber.join(first);
        expect(yield* target.try(good)).toBe("in");
        expect(target.state.asked).toBe(2);
      }
    })
  );

  it.live("a new key isn't kept out by a stranger who hangs up", () =>
    Effect.gen(function* hungUp() {
      const target = issuer("empty");
      expect(yield* target.try(good)).toEqual(unknownKey);
      target.state.reply = "abandoned";
      yield* pass(Duration.seconds(30));

      const stranger = yield* Effect.forkChild(target.try(madeUp));

      yield* target.askedFor(2);

      target.state.reply = "up";
      yield* pass(Duration.seconds(5));
      expect(yield* target.try(good)).toBe("in");
      expect(target.state.asked).toBe(3);
      yield* Fiber.interrupt(stranger);
    })
  );

  it.live("a fetch that was abandoned doesn't block the next caller", () =>
    Effect.gen(function* abandoned() {
      const target = issuer("abandoned");
      const first = yield* Effect.forkChild(target.try(good));
      yield* target.askedFor(1);

      target.state.reply = "up";
      const second = yield* Effect.forkChild(target.try(good));
      yield* pass(Duration.seconds(5));
      expect(yield* Fiber.join(second)).toBe("in");
      expect(target.state.asked).toBe(2);
      yield* Fiber.interrupt(first);
    })
  );
});
