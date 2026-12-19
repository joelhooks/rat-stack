import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Config, Effect } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  ProofChecker,
  shrinkFailingPrefix,
  SpecChecker,
  spockLayer,
  TraceChecker,
  TraceGenerator,
} from "../src/index.js";

const toggle = {
  budget: "20 seconds",
  module: "Toggle",
  model: "safe",
  spec: `struct State { flag: Bool, key: Nat }
impl State {
    action init() -> State { State { flag: false, key: 1 } }
    action flip(self) -> State { Self { ..self, flag: !self.flag } }
    action set(self) -> State { require !self.flag; self.flip() }
    fn clear(self) -> Bool { !self.flag }
    fn stays(self, next: State) -> Bool { self.flag == next.flag }
    fn progress() -> Temporal { eventually(fn(s: State) { s.flag }) }
}
model safe { init = State::init; next = State::flip; }
model bug { ..safe; invariants = [State::clear]; }
model live { ..safe; properties = [State::progress]; }
model stuck { ..safe; next = State::set; }
model step { ..safe; step_properties = [State::stays]; }`,
} as const;

const ledger = {
  budget: "20 seconds",
  module: "Ledger",
  spec: `struct State { stock: Int, sold: Int }
impl State {
    action init() -> State { State { stock: 4, sold: 0 } }
    action sell(self) -> State {
        require self.stock > 0;
        Self { stock: self.stock - 1, sold: self.sold + 1 }
    }
    fn balanced(self) -> Bool { self.stock + self.sold == 4 }
}
model ledger {
    init = State::init;
    next = State::sell;
    deadlock = false;
    invariants = [State::balanced];
}`,
} as const;

const initial = '{"state":{"flag":false}}';

const walks = {
  budget: "20 seconds",
  module: "Walk",
  spec: `struct State { position: Int }
impl State {
    action init() -> State { State { position: 0 } }
    action left(self) -> State { Self { position: self.position - 1 } }
    action right(self) -> State { Self { position: self.position + 1 } }
    action next(self) -> State { any { self.left(), self.right(), } }
}
model walk { init = State::init; next = State::next; }`,
  count: 2,
  steps: 5,
  seed: 31,
} as const;

const trace = `${initial}\n{"action":"flip","state":{"flag":true}}`;

const hasSolver = ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
  spawner.exitCode(ChildProcess.make("z3", ["-version"]))
).pipe(Effect.isSuccess, Effect.provide(NodeServices.layer));

it.layer(spockLayer, { excludeTestServices: true })("Spock", (test) => {
  test.effect(
    "generates replayable coverage and repeatable seeded random walks",
    () =>
      Effect.gen(function* generate() {
        const generator = yield* TraceGenerator;
        const checker = yield* TraceChecker;

        for (const strategy of ["coverage", "random"] as const) {
          const run = { ...walks, strategy };
          const result = yield* generator.generate(run);
          expect(result).toMatchObject({
            kind: "generated",
            strategy,
            seed: walks.seed,
          });

          if (result.kind === "notChecked") {
            return;
          }

          expect(result.traces).toHaveLength(walks.count);

          if (strategy === "coverage") {
            expect(result.coveredActions.toSorted()).toEqual([
              "State::left",
              "State::right",
            ]);
            expect(result.totalLeafActions).toBe(3);
          } else {
            expect(yield* generator.generate(run)).toEqual(result);
          }

          for (const { events } of result.traces) {
            expect(events).toHaveLength(walks.steps + 1);
            expect(
              yield* checker.trace({
                ...walks,
                trace: events.map((event) => JSON.stringify(event)).join("\n"),
              })
            ).toMatchObject({ kind: "matched", matched: events.length });
          }
        }
      })
  );

  test.effect(
    "keeps generation failures and timeouts out of the schedule set",
    () =>
      Effect.gen(function* incompleteGeneration() {
        const generator = yield* TraceGenerator;
        const run = { ...walks, strategy: "random" } as const;
        const invalid = yield* generator.generate({ ...run, spec: "invalid" });
        const stopped = yield* generator.generate({ ...run, budget: 0 });
        expect(invalid.kind === "notChecked" && invalid.reason).toContain(
          "invalid"
        );
        expect(stopped.kind === "notChecked" && stopped.reason).toContain(
          "budget"
        );
      })
  );

  test.effect(
    "keeps the last confirmed divergence when a shorter probe times out",
    () =>
      Effect.gen(function* incompleteShrink() {
        const checker = yield* TraceChecker;
        const prefix = `${initial}\n{"action":"flip","state":{"flag":false}}`;

        const failure = yield* shrinkFailingPrefix({
          ...toggle,
          trace: `${prefix}\n${trace}`,
        }).pipe(
          Effect.provideService(TraceChecker, {
            trace: (run) =>
              run.trace === initial
                ? Effect.succeed({
                    kind: "notChecked",
                    reason: "budget exhausted",
                  } as const)
                : checker.trace(run),
          })
        );

        expect(failure).toMatchObject({
          kind: "diverged",
          line: 2,
          originalLength: 4,
          shrunkLength: 2,
          trace: prefix,
          incompleteReason: "budget exhausted",
        });
      })
  );

  test.effect("shrinks recorded observations to the first incorrect flip", () =>
    Effect.gen(function* shrink() {
      const prefix = `${trace}\n{"action":"flip","state":{"flag":true}}`;

      const failure = yield* shrinkFailingPrefix({
        ...toggle,
        trace: `${prefix}\n${trace}\n`,
      });

      expect(failure).toMatchObject({
        kind: "diverged",
        originalLength: 5,
        shrunkLength: 3,
        line: 3,
        summary: "flag: observed true, expected false",
        trace: prefix,
      });
      expect(yield* shrinkFailingPrefix({ ...toggle, trace })).toMatchObject({
        kind: "matched",
      });
    })
  );

  test.effect(
    "counts exact states including the return to the initial state",
    () =>
      Effect.gen(function* complete() {
        const checker = yield* SpecChecker;
        expect(yield* checker.check(toggle)).toEqual({
          kind: "checked",
          distinct: 2,
          generated: 3,
          depth: 2,
        });
      })
  );

  test.effect(
    "preserves the action and state snapshots that break an invariant",
    () =>
      Effect.gen(function* violation() {
        const checker = yield* SpecChecker;
        expect(yield* checker.check({ ...toggle, model: "bug" })).toMatchObject(
          {
            kind: "counterexample",
            kindDetail: "invariant",
            violated: "State::clear",
            trace: [
              { index: 0, state: { flag: "false", key: "1" } },
              {
                index: 1,
                action: "State::flip",
                state: { flag: "true", key: "1" },
              },
            ],
          }
        );
      })
  );

  test.effect("retains a temporal loop back to the initial state", () =>
    Effect.gen(function* temporal() {
      const checker = yield* SpecChecker;
      expect(yield* checker.check({ ...toggle, model: "live" })).toMatchObject({
        kind: "counterexample",
        kindDetail: "property",
        violated: "State::progress",
        loopStart: 0,
      });
    })
  );

  test.effect("distinguishes a deadlock from a forbidden step", () =>
    Effect.gen(function* step() {
      const checker = yield* SpecChecker;
      expect(yield* checker.check({ ...toggle, model: "stuck" })).toMatchObject(
        {
          kind: "counterexample",
          kindDetail: "deadlock",
        }
      );
      expect(yield* checker.check({ ...toggle, model: "step" })).toMatchObject({
        kind: "counterexample",
        kindDetail: "step_property",
        violated: "State::stays",
      });
    })
  );

  test.effect("rejects malformed specs and interrupted searches", () =>
    Effect.gen(function* incomplete() {
      const checker = yield* SpecChecker;
      const malformed = yield* checker.check({ ...toggle, spec: "invalid" });
      const stopped = yield* checker.check({ ...toggle, budget: 0 });
      expect(malformed.kind === "notChecked" && malformed.reason).toContain(
        "invalid"
      );
      expect(stopped.kind === "notChecked" && stopped.reason).toContain(
        "budget"
      );
    })
  );

  test.effect("matches partial observations and reports unseen fields", () =>
    Effect.gen(function* partial() {
      const checker = yield* TraceChecker;
      expect(
        yield* checker.trace({
          ...toggle,
          trace,
          maxStates: 10,
          requireAllActions: true,
        })
      ).toEqual({
        kind: "matched",
        states: 2,
        matched: 2,
        coverage: {
          actions: ["State::flip"],
          leafActions: ["State::flip"],
          missingActions: [],
          observedFields: ["flag"],
          specFields: ["flag", "key"],
          missingFields: ["key"],
          stutters: 0,
        },
      });
    })
  );

  test.effect(
    "pinpoints the observed field that differs on the second line",
    () =>
      Effect.gen(function* divergence() {
        const checker = yield* TraceChecker;
        expect(
          yield* checker.trace({
            ...toggle,
            trace: trace.replace("true", "false"),
          })
        ).toMatchObject({
          kind: "diverged",
          line: 2,
          states: 2,
          matched: 1,
          summary: "flag: observed false, expected true",
        });
      })
  );

  test.effect("reports a matching transition that breaks an invariant", () =>
    Effect.gen(function* invariant() {
      const checker = yield* TraceChecker;
      expect(
        yield* checker.trace({ ...toggle, model: "bug", trace })
      ).toMatchObject({
        kind: "diverged",
        line: 2,
        matched: 1,
        summary: "invariant: State::clear",
      });
    })
  );

  test.effect(
    "keeps invalid input and missed coverage distinct from divergence",
    () =>
      Effect.gen(function* invalidTrace() {
        const checker = yield* TraceChecker;

        for (const run of [
          { ...toggle, trace: '{"state":' },
          { ...toggle, trace, spec: "invalid" },
          { ...toggle, trace, requireAllFields: true },
          { ...toggle, trace: initial, requireAllActions: true },
        ]) {
          expect((yield* checker.trace(run)).kind).toBe("notChecked");
        }
      })
  );

  test.effect(
    "proves stock conservation and rejects a double-counted sale with Z3",
    () =>
      Effect.gen(function* induction() {
        const checker = yield* ProofChecker;
        const ci = yield* Config.String("CI").pipe(Config.withDefault("false"));
        const valid = yield* checker.prove(ledger);

        const broken = yield* checker.prove({
          ...ledger,
          spec: ledger.spec.replace("sold + 1", "sold + 2"),
        });

        if (ci !== "true" && !(yield* hasSolver)) {
          for (const result of [valid, broken]) {
            expect(result.kind === "notChecked" && result.reason).toContain(
              "z3"
            );
          }

          return;
        }

        expect(valid).toEqual({
          kind: "proved",
          backend: "spock-z3",
          obligations: 3,
          missing: 0,
          omitted: 0,
        });
        expect(broken).toMatchObject({
          kind: "unproved",
          failed: 1,
          obligations: 3,
          missing: 0,
          omitted: 0,
        });
        expect(broken.kind === "unproved" && broken.reason).toContain(
          "State::balanced"
        );
      })
  );
});
