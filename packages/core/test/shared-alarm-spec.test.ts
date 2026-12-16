import { expect, it } from "@effect/vitest";
import { makeBarrier, replayTrace } from "@rat-stack/spec";
import type { Counterexample, TraceDriver, TraceStep } from "@rat-stack/spec";
import {
  Effect,
  Fiber,
  FileSystem,
  Option,
  Path,
  Result,
  Schema,
} from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { reconcileAlarmDeadline } from "../src/shared-alarm.js";
import { checkSpec, protocolLayer } from "./fixtures/protocol-spec.js";

const cases = [
  ["CompetingOverwrite", "EarliestObligationArmed"],
  ["ClearWhileOtherActive", "EarliestObligationArmed"],
  ["CancelStrandsCleanup", "NoStrandedObligation"],
  ["CrashBeforeArm", "NoStrandedObligation"],
  ["RestartClearsAlarm", "NoStrandedObligation"],
] as const;

type Fault = (typeof cases)[number][0];

const check = Effect.fnUntraced(function* check(suffix: Fault | "") {
  const files = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const module = "SharedAlarm";
  const base = path.resolve(import.meta.dirname, "../spec", module);

  const configs = {
    "": files.readFileString(`${base}.cfg`),
    CompetingOverwrite: files.readFileString(`${base}CompetingOverwrite.cfg`),
    ClearWhileOtherActive: files.readFileString(
      `${base}ClearWhileOtherActive.cfg`
    ),
    CancelStrandsCleanup: files.readFileString(
      `${base}CancelStrandsCleanup.cfg`
    ),
    CrashBeforeArm: files.readFileString(`${base}CrashBeforeArm.cfg`),
    RestartClearsAlarm: files.readFileString(`${base}RestartClearsAlarm.cfg`),
  };

  return yield* checkSpec({
    budget: "20 seconds",
    module,
    cfg: yield* configs[suffix],
    spec: yield* files.readFileString(`${base}.tla`),
  });
});

const names = ["retry", "retention", "cleanup"] as const;

type Deadlines = Record<(typeof names)[number], number>;

const arm = (due: Deadlines) => {
  const obligations = Object.fromEntries(
    names.map(
      (name) =>
        [
          name,
          due[name] === 0
            ? { status: "cleared" as const }
            : { status: "active" as const, deadline: due[name] },
        ] as const
    )
  );

  return Option.getOrElse(
    Result.getOrThrow(reconcileAlarmDeadline(obligations)),
    () => 0
  );
};

const replay = Effect.fnUntraced(function* replay(
  trace: Counterexample["trace"],
  fault?: Fault
) {
  let due: Deadlines = { retry: 0, retention: 0, cleanup: 0 };
  let alarm = 0;
  let online = true;

  let pending:
    | { commit: Effect.Effect<void>; crash: Effect.Effect<void> }
    | undefined;

  const begin = Effect.fnUntraced(function* begin({
    action,
    state,
  }: TraceStep) {
    expect(online).toBe(true);
    expect(pending).toBeUndefined();
    const target = names.find((name) => JSON.stringify(name) === state.target);

    if (target === undefined) {
      return yield* Effect.die("Missing obligation");
    }

    const cancelRetry = action === "Cancel" && target === "retry";

    const update = (current: Deadlines) =>
      cancelRetry
        ? { ...current, retry: 0, cleanup: 1 }
        : {
            ...current,
            [target]: action === "Schedule" ? Number(state.deadline) : 0,
          };

    const staged = update(due);
    const captured = arm(staged);
    const barrier = yield* makeBarrier();

    const fiber = yield* Effect.forkChild(
      Effect.gen(function* publish() {
        yield* barrier.arrive;
        due = update(due);

        if (fault === "CompetingOverwrite" && action === "Schedule") {
          alarm = captured;
        } else if (fault === "ClearWhileOtherActive" && action === "Complete") {
          alarm = 0;
        } else if (fault === "CancelStrandsCleanup" && cancelRetry) {
          alarm = arm({ ...due, cleanup: 0 });
        } else {
          alarm = arm(due);
        }
      })
    );

    yield* barrier.awaitArrival;

    pending = {
      commit: barrier.release.pipe(Effect.andThen(Fiber.join(fiber))),
      crash: Effect.gen(function* interrupt() {
        yield* Fiber.interrupt(fiber);

        if (fault === "CrashBeforeArm" && action === "Schedule") {
          due = staged;
        }
      }),
    };

    return yield* Effect.void;
  });

  const compete = ({ state }: TraceStep) =>
    Effect.sync(() => {
      const changed = names.filter((name) => due[name] !== Number(state[name]));
      expect(changed).toHaveLength(1);

      for (const name of changed) {
        due = { ...due, [name]: Number(state[name]) };
      }

      alarm = arm(due);
    });

  const commit = Effect.fnUntraced(function* commit() {
    if (!pending) {
      return yield* Effect.die("No update to commit");
    }

    const publication = pending.commit;
    pending = undefined;

    return yield* publication;
  });

  const crash = Effect.fnUntraced(function* crash() {
    if (pending) {
      yield* pending.crash;
      pending = undefined;
    }

    online = false;
  });

  const driver: TraceDriver<Deadlines & { alarm: number; online: boolean }> = {
    actions: new Map([
      ["Schedule", begin],
      ["Complete", begin],
      ["Cancel", begin],
      ["Compete", compete],
      ["Commit", commit],
      ["Crash", crash],
      [
        "Restart",
        () =>
          Effect.sync(() => {
            expect(online).toBe(false);
            online = true;

            if (fault === "RestartClearsAlarm") {
              alarm = 0;
            }
          }),
      ],
    ]),
    observe: Effect.sync(() => ({ ...due, alarm, online })),
    project: ({ state }) => ({
      retry: Number(state.retry),
      retention: Number(state.retention),
      cleanup: Number(state.cleanup),
      alarm: Number(state.alarm),
      online: state.online === "TRUE",
    }),
  };

  if (fault) {
    yield* replayTrace(trace, driver);
  } else {
    const divergence = yield* Effect.flip(replayTrace(trace, driver));
    expect(divergence._tag).toBe("TraceDivergence");
    expect(divergence).toMatchObject({
      index: trace.length - 1,
    });
    const active = Object.values(due).filter((at) => at > 0);
    expect(alarm).toBe(active.length === 0 ? 0 : Math.min(...active));
  }
});

it.layer(protocolLayer, { excludeTestServices: true })(
  "shared alarm",
  (test) => {
    test.effect(
      "exhausts competing updates and restarts with zero queued states",
      () =>
        Effect.gen(function* safety() {
          expect(yield* check("")).toMatchObject({
            kind: "checked",
            distinct: 1928,
          });
        })
    );

    for (const [fault, invariant] of cases) {
      test.effect(`${fault} breaks ${invariant} only without its guard`, () =>
        Effect.gen(function* witness() {
          const result = yield* check(fault);
          expect(result).toMatchObject({
            kind: "counterexample",
            kindDetail: "invariant-violation",
            violated: invariant,
          });

          if (result.kind !== "counterexample") {
            return yield* Effect.die(result);
          }

          yield* replay(result.trace, fault);

          return yield* replay(result.trace);
        })
      );
    }
  }
);

it.prop(
  "the earliest active deadline wins regardless of name, order or retired work",
  [
    Arbitrary.array(
      Arbitrary.schema(Schema.Int.check(Schema.isGreaterThan(0)))
    ),
  ],
  ([deadlines]) => {
    const active = deadlines.map(
      (deadline, index) =>
        [`job-${index}`, { status: "active", deadline }] as const
    );

    const expected = Option.fromUndefinedOr(
      deadlines.toSorted((a, b) => a - b).at(0)
    );

    for (const entries of [active, active.toReversed()]) {
      expect(
        reconcileAlarmDeadline({
          ...Object.fromEntries(entries),
          completed: { status: "completed", deadline: 1 },
          cleared: { status: "cleared" },
        })
      ).toEqual(Result.succeed(expected));
    }
  }
);

it.prop(
  "refuses an incomplete alarm plan even when another deadline is valid",
  [Arbitrary.schema(Schema.String)],
  ([name]) => {
    for (const deadline of [
      undefined,
      null,
      0,
      -1,
      1.5,
      Number.NaN,
      Infinity,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(
        Result.isFailure(
          reconcileAlarmDeadline({
            retry: { status: "active", deadline: 1 },
            [name]: { status: "active", deadline },
          })
        )
      ).toBe(true);
    }
  }
);
