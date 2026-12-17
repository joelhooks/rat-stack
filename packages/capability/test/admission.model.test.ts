import { expect, it } from "@effect/vitest";
import { Cause, Deferred, Effect, Exit, Fiber, Logger } from "effect";
import { TestClock } from "effect/testing";
import * as fc from "fast-check";
import { initialTransition, transition } from "xstate";

import { ActorWatch } from "../src/actor-watch.js";
import {
  admissionMachine,
  CodeModeAdmission,
  openAdmissionWindow,
  withAdmission,
} from "../src/admission.js";
import type { Attempt } from "../src/admission.js";

it("rejects a repeat window beyond the retained interval", () => {
  expect(() => admissionMachine({ intervalMs: 100, repeatMs: 101 })).toThrow(
    /reduce `repeatMs`/u
  );
});

const sample = { caller: "a", codeDigest: "query", inputDigest: "one" };

it.effect(
  "alarms on a duplicate release or an outstanding ticket at shutdown, not on balanced traffic",
  () =>
    Effect.gen(function* pointsOutLeaks() {
      for (const releases of [0, 1, 2]) {
        const events: string[] = [];

        const log = Logger.make(({ message }) => {
          events.push(JSON.stringify(message));
        });

        yield* Effect.gen(function* lifetime() {
          const gate = yield* openAdmissionWindow();

          const ticket = yield* gate.enter({
            ...sample,
            caller: "never-log-this",
          });

          for (let i = 0; i < releases; i += 1) {
            yield* ticket.release("completed");
          }
        }).pipe(Effect.scoped, Effect.provide(Logger.layer([log])));

        const alarms = events.filter((message) =>
          message.includes("admission balance mismatch")
        );

        expect(alarms.length > 0).toBe(releases !== 1);
        expect(JSON.stringify(events)).not.toContain("never-log-this");
      }
    })
);

it("partitions arbitrary bursts by caller and request, with a hard isolate ceiling", () => {
  const machine = admissionMachine({
    callerLimit: 4,
    totalLimit: 9,
    repeats: 2,
  });

  const attempt = fc.record({
    caller: fc.constantFrom("a", "b", "c"),
    codeDigest: fc.constantFrom("query", "read"),
    inputDigest: fc.constantFrom("one", "two"),
  });

  fc.assert(
    fc.property(
      fc.array(attempt, { maxLength: 40, minLength: 10 }),
      (burst) => {
        let [state] = initialTransition(machine, {
          active: [],
          starts: 0,
          finishes: 0,
          recent: [],
          refusal: null,
          mismatch: false,
        });

        const counts = new Map<string, number>();
        const pairs = new Map<string, number>();
        let accepted = 0;

        for (const item of burst) {
          const key = JSON.stringify(item);
          const repeats = pairs.get(key) ?? 0;
          const calls = counts.get(item.caller) ?? 0;
          const allowed = accepted < 9 && calls < 4 && repeats < 2;
          [state] = transition(machine, state, {
            type: "request",
            attempt: { ...item, at: 10 },
          });
          expect(state.context.refusal === null).toBe(allowed);

          if (allowed) {
            accepted += 1;
            counts.set(item.caller, calls + 1);
            pairs.set(key, repeats + 1);
          }

          expect(state.context.active).toHaveLength(accepted);
        }

        for (const ticket of state.context.active.toReversed()) {
          [state] = transition(machine, state, {
            type: "finish",
            ticket,
            outcome: "completed",
          });
        }

        expect(state.context.finishes).toBe(accepted);
        expect(state.context.active).toEqual([]);
      }
    )
  );
});

it.effect("rate limits win repeat ties and blank caller keys never enter", () =>
  Effect.gen(function* ties() {
    const gate = yield* openAdmissionWindow({
      callerLimit: 1,
      intervalMs: 100,
      repeats: 1,
      repeatMs: 100,
    });

    const ticket = yield* gate.enter(sample);
    yield* ticket.release("completed");
    expect(yield* Effect.flip(gate.enter(sample))).toMatchObject({
      kind: "RateLimited",
      scope: "caller",
      retryAfterMs: 100,
    });
    expect(
      yield* Effect.flip(gate.enter({ ...sample, caller: "  " }))
    ).toMatchObject({ retry: { safe: false } });
    expect(yield* gate.balance).toMatchObject({
      starts: 1,
      finishes: 1,
      completed: 1,
      refused: 2,
    });
  })
);

it.effect("a refusal does not publish a new window to concurrent actors", () =>
  Effect.gen(function* immutable() {
    const gate = yield* openAdmissionWindow({ callerLimit: 1 });
    const cells: unknown[] = [];

    const attempt = gate.enter(sample).pipe(
      Effect.provideService(ActorWatch, {
        watch: (_name, actor) =>
          Effect.sync(() => {
            const snap = actor.getSnapshot();

            if ("context" in snap) {
              cells.push(snap.context);
            }
          }),
      })
    );

    const ticket = yield* attempt;
    yield* Effect.flip(attempt);
    yield* Effect.flip(attempt);
    yield* ticket.release("completed");
    expect(cells).toHaveLength(3);
    expect(cells[2]).toBe(cells[1]);
  })
);

const exits = {
  completed: Effect.void,
  failed: Effect.fail("failure"),
  timedOut: Effect.fail(new Cause.TimeoutError()),
  interrupted: Effect.interrupt,
  hostLoss: Effect.die("defect"),
};

it.effect(
  "counts every admitted outcome, including defects and cancellation",
  () =>
    Effect.gen(function* outcomes() {
      const gate = yield* openAdmissionWindow({ repeats: 6 });

      for (const job of Object.values(exits)) {
        const run: Effect.Effect<void, string | Cause.TimeoutError> = job;
        yield* withAdmission(sample, run).pipe(
          Effect.provideService(CodeModeAdmission, gate),
          Effect.forkChild,
          Effect.flatMap(Fiber.await)
        );
      }

      expect(yield* gate.balance).toEqual({
        starts: 5,
        finishes: 5,
        refused: 0,
        completed: 1,
        failed: 1,
        timedOut: 1,
        interrupted: 1,
        hostLoss: 1,
        active: 0,
        mismatch: false,
      });
    })
);

interface Model {
  now: number;
  starts: number;
  history: (Attempt & { at: number })[];
  tickets: number[];
}

it("shrinks interleaved starts, exact refusals and out-of-order finishes", () => {
  const machine = admissionMachine({
    callerLimit: 3,
    totalLimit: 4,
    intervalMs: 100,
    repeatMs: 20,
    repeats: 2,
  });

  const initial = () => {
    const [state] = initialTransition(machine, {
      active: [],
      starts: 0,
      finishes: 0,
      recent: [],
      refusal: null,
      mismatch: false,
    });

    return { state };
  };

  type Command = fc.Command<Model, ReturnType<typeof initial>>;

  const start = fc
    .record({
      delay: fc.constantFrom(0, 1, 19, 20, 100),
      caller: fc.constantFrom("a", "b"),
      inputDigest: fc.constantFrom("one", "two"),
    })
    .map(({ delay, caller, inputDigest }): Command => ({
      check: () => true,
      toString: () => JSON.stringify({ caller, delay, inputDigest }),
      run(model, real) {
        model.now += delay;
        const at = model.now;
        const attempt = { ...sample, caller, inputDigest, at };
        const live = model.history.filter((x) => at - x.at < 100);
        const mine = live.filter((x) => x.caller === caller);

        const repeated = mine.filter(
          (x) => x.inputDigest === inputDigest && at - x.at < 20
        );

        const candidates = [
          {
            kind: "RateLimited",
            scope: "caller",
            retryAfterMs: mine.length >= 3 ? 100 + (mine[0]?.at ?? 0) - at : 0,
          },
          {
            kind: "RateLimited",
            scope: "isolate",
            retryAfterMs: live.length >= 4 ? 100 + (live[0]?.at ?? 0) - at : 0,
          },
          {
            kind: "LoopDetected",
            scope: "repeat",
            retryAfterMs:
              repeated.length >= 2 ? 20 + (repeated[0]?.at ?? 0) - at : 0,
          },
        ]
          .filter((x) => x.retryAfterMs > 0)
          .toSorted((a, b) => b.retryAfterMs - a.retryAfterMs);

        const expected = candidates[0] ?? null;

        if (expected === null) {
          model.starts += 1;
          model.tickets.push(model.starts);
          model.history.push(attempt);
        }

        const [next] = transition(machine, real.state, {
          type: "request",
          attempt,
        });

        real.state = next;
        expect(real.state.context.refusal).toEqual(expected);
        expect(real.state.context.active).toEqual(model.tickets);
      },
    }));

  const finish = fc
    .tuple(
      fc.nat(),
      fc.constantFrom(
        "completed" as const,
        "failed" as const,
        "hostLoss" as const,
        "interrupted" as const,
        "timedOut" as const
      )
    )
    .map(([index, outcome]): Command => ({
      check: (m) => m.tickets.length > 0,
      toString: () => JSON.stringify({ index, outcome }),
      run(model, real) {
        const [ticket] = model.tickets.splice(index % model.tickets.length, 1);

        if (ticket === undefined) {
          throw new Error("Missing ticket");
        }

        const [next] = transition(machine, real.state, {
          type: "finish",
          ticket,
          outcome,
        });

        real.state = next;
        expect(real.state.context.active).toEqual(model.tickets);
        expect(real.state.context.finishes).toBe(
          model.starts - model.tickets.length
        );
        expect(real.state.context.mismatch).toBe(false);
      },
    }));

  fc.assert(
    fc.property(
      fc.commands([start, start, finish], { maxCommands: 45 }),
      (commands) => {
        fc.modelRun(
          () => ({
            model: { now: 0, starts: 0, history: [], tickets: [] },
            real: initial(),
          }),
          commands
        );
      }
    ),
    { numRuns: 200 }
  );
});

it.effect(
  "admission is atomic and cancellation releases the last active ticket",
  () =>
    Effect.gen(function* concurrent() {
      const gate = yield* openAdmissionWindow();
      const port = Effect.provideService(CodeModeAdmission, gate);
      const ready = yield* Deferred.make<boolean>();

      const hold = yield* withAdmission(
        sample,
        Deferred.succeed(ready, true).pipe(Effect.andThen(Effect.never))
      ).pipe(port, Effect.forkChild);

      yield* Deferred.await(ready);

      const starts = yield* Effect.forEach(
        Array.from({ length: 10 }),
        () => withAdmission(sample, Effect.void).pipe(port, Effect.exit),
        { concurrency: "unbounded" }
      );

      expect(starts.filter(Exit.isSuccess)).toHaveLength(2);
      expect(yield* gate.balance).toMatchObject({
        starts: 3,
        finishes: 2,
        active: 1,
      });
      yield* Fiber.interrupt(hold);
      expect(yield* gate.balance).toMatchObject({
        refused: 8,
        interrupted: 1,
        completed: 2,
        starts: 3,
        finishes: 3,
        active: 0,
        mismatch: false,
      });
    })
);

it.effect(
  "cool-down excludes rejected attempts, admits changed inputs and permits normal polling",
  () =>
    Effect.gen(function* cadence() {
      const gate = yield* openAdmissionWindow({ callerLimit: 100 });

      const start = (attempt = sample) =>
        withAdmission(attempt, Effect.void).pipe(
          Effect.provideService(CodeModeAdmission, gate)
        );

      yield* start();
      yield* start();
      yield* start();
      yield* TestClock.adjust(4000);
      expect(yield* Effect.flip(start())).toMatchObject({
        kind: "LoopDetected",
        retryAfterMs: 1000,
      });
      yield* start({ ...sample, inputDigest: "different" });
      yield* start({ ...sample, codeDigest: "different" });
      yield* start({ ...sample, caller: "different" });
      yield* TestClock.adjust(1000);

      for (let poll = 0; poll < 20; poll += 1) {
        yield* start();
        yield* TestClock.adjust(3000);
      }
    })
);
