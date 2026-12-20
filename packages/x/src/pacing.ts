import {
  Clock,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect";

import { BudgetRefusal, PacedCall } from "./audit.js";
import type { PacingEvent } from "./audit.js";
import { RateLimited } from "./failures.js";
import type { Unauthorized } from "./failures.js";

const minuteMs = 60_000;

const dayMs = 86_400_000;

const nanosPerMs = 1_000_000n;

const positiveBudget = Schema.Int.check(Schema.isGreaterThan(0));

export const PacingBudget = Schema.Struct({
  perMinute: positiveBudget,
  perDay: positiveBudget,
  maxWaitMs: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: dayMs })),
});

interface CallerBudget {
  readonly resetAt: number;
  readonly nextAt: bigint;
  readonly used: number;
}

const Dispatch = Schema.TaggedStruct("dispatch", {});

const Wait = Schema.TaggedStruct("wait", { remaining: Schema.BigInt });

type Decision =
  | typeof Dispatch.Type
  | typeof BudgetRefusal.Type
  | typeof Wait.Type;

const millisCeiling = (nanos: bigint) =>
  Math.ceil(Number(nanos) / Number(nanosPerMs));

const makePacer = (budget: typeof PacingBudget.Type) => {
  const spacing = BigInt(Math.ceil(minuteMs / budget.perMinute)) * nanosPerMs;
  const maxWait = BigInt(budget.maxWaitMs) * nanosPerMs;
  const callers = new Map<string, CallerBudget>();
  let resetAt = 0;

  const decide = (
    caller: string,
    clock: Clock.Clock,
    deadline: bigint,
    resumed: boolean
  ): Decision => {
    const wall = clock.currentTimeMillisUnsafe();
    const now = clock.monotonicTimeNanosUnsafe();

    if (wall >= resetAt) {
      resetAt = (Math.floor(wall / dayMs) + 1) * dayMs;

      for (const [key, value] of callers) {
        if (value.nextAt <= now) {
          callers.delete(key);
        }
      }
    }

    const previous = callers.get(caller);
    const used = previous?.resetAt === resetAt ? previous.used : 0;
    const nextAt = previous?.nextAt ?? now;

    if (used >= budget.perDay) {
      return BudgetRefusal.make({
        resetAt: Math.max(resetAt, wall + millisCeiling(nextAt - now)),
      });
    }

    if ((resumed && now > deadline) || (nextAt > now && nextAt > deadline)) {
      return BudgetRefusal.make({
        resetAt: wall + Math.max(0, millisCeiling(nextAt - now)),
      });
    }

    if (nextAt > now) {
      return Wait.make({ remaining: nextAt - now });
    }

    callers.set(caller, { resetAt, nextAt: now + spacing, used: used + 1 });

    return Dispatch.make({});
  };

  return { decide, maxWait };
};

const XPacing = Context.Reference<Option.Option<ReturnType<typeof makePacer>>>(
  "@rat-stack/x/pacing/XPacing",
  { defaultValue: Option.none }
);

const decodeBudget = Schema.decodeUnknownEffect(PacingBudget);

export const xPacingLayer = (budget: typeof PacingBudget.Type) =>
  Layer.effect(
    XPacing,
    decodeBudget(budget).pipe(
      Effect.map((value) => Option.some(makePacer(value)))
    )
  );

export type CallProvider = <A, E, R>(
  run: () => Effect.Effect<A, E, R>
) => Effect.Effect<A, E | RateLimited | Unauthorized, R>;

export const providerCaller = Effect.fnUntraced(function* providerCaller(
  caller: string,
  confirmSession: Effect.Effect<void, Unauthorized>,
  events: (typeof PacingEvent.Type)[]
): Effect.fn.Return<CallProvider> {
  const pacer = yield* XPacing;

  if (Option.isNone(pacer)) {
    return (run) => run();
  }

  const clock = yield* Clock.Clock;
  let remainingWait = pacer.value.maxWait;

  return Effect.fnUntraced(function* callProvider(run) {
    const start = clock.monotonicTimeNanosUnsafe();
    const deadline = start + remainingWait;
    let decision = pacer.value.decide(caller, clock, deadline, false);
    const waitedForSlot = Predicate.isTagged(decision, "wait");

    while (Predicate.isTagged(decision, "wait")) {
      yield* clock.sleep(Duration.nanos(decision.remaining));
      yield* confirmSession;
      decision = pacer.value.decide(caller, clock, deadline, true);
    }

    if (Predicate.isTagged(decision, "budget-refused")) {
      events.push(decision);

      return yield* new RateLimited({ resetAt: decision.resetAt });
    }

    const waited = waitedForSlot
      ? clock.monotonicTimeNanosUnsafe() - start
      : 0n;

    remainingWait = waited < remainingWait ? remainingWait - waited : 0n;
    events.push(PacedCall.make({ waitedMs: millisCeiling(waited) }));

    return yield* run();
  });
});
