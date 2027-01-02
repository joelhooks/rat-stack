import { it } from "@effect/vitest";
import { Effect, Schema as S, Semaphore } from "effect";

import { runSenderSuite } from "../src/conformance.ts";
import type { OpenSender } from "../src/conformance.ts";
import { Request } from "../src/values.ts";

const same = S.toEquivalence(Request);

const memory: OpenSender = Effect.fnUntraced(function* memory({
  now,
  count,
  beforeLock,
}) {
  const gate = yield* Semaphore.make(1);
  const accepted: string[] = [];
  const received = new Set<string>();

  const decisions = new Map<
    string,
    { request: typeof Request.Type; answer: "accepted" | "refused" }
  >();

  return {
    accepted: Effect.sync(() => [...accepted]),
    sender: {
      lookup: (key) =>
        Effect.sync(
          () =>
            decisions.get(key)?.answer ??
            (received.has(key) ? "silent" : "unknown")
        ),
      offer: (request) =>
        Effect.andThen(
          Effect.andThen(
            Effect.sync(() => received.add(request.key)),
            beforeLock
          ),
          gate.withPermits(1)(
            Effect.gen(function* decide() {
              const old = decisions.get(request.key);

              if (old) {
                return same(request, old.request)
                  ? old.answer
                  : ("refused" as const);
              }

              const time = yield* now;
              const size = yield* count;

              const ok =
                time >= request.due &&
                time <= request.deadline &&
                size >= request.destination.min &&
                size <= request.destination.max;

              const answer = ok ? ("accepted" as const) : ("refused" as const);
              decisions.set(request.key, {
                request: structuredClone(request),
                answer,
              });

              if (ok) {
                accepted.push(request.key);
              }

              return answer;
            })
          )
        ),
    },
  };
});

it.effect(
  "a sender serializes offers and records its decision at acceptance",
  () => runSenderSuite(memory)
);
