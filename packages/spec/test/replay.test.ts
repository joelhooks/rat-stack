import { expect, it } from "@effect/vitest";
import { Effect, Fiber, Ref } from "effect";

import {
  makeBarrier,
  replayTrace,
  SpecChecker,
  spockLayer,
} from "../src/index.js";
import type { TraceDriver } from "../src/index.js";

const race = {
  budget: "20 seconds",
  module: "EraseRace",
  spec: `struct State { marker: Bool, erased: Bool, read: Bool, saved: Bool, stale: Bool }
impl State {
    action init() -> State {
        State { marker: false, erased: false, read: false, saved: false, stale: false }
    }
    action Read(self) -> State {
        require !self.read;
        Self { ..self, read: true, stale: self.marker }
    }
    action Erase(self) -> State {
        require !self.erased;
        Self { ..self, marker: true, erased: true }
    }
    action Save(self) -> State {
        require self.read && !self.saved;
        Self { ..self, marker: self.stale, saved: true }
    }
    action next(self) -> State { any { self.Read(), self.Erase(), self.Save() } }
    fn Sticky(self) -> Bool { self.erased ==> self.marker }
}
model race {
    init = State::init;
    next = State::next;
    deadlock = false;
    invariants = [State::Sticky];
    expect = invariant(State::Sticky);
}`,
} as const;

const startWriters = Effect.fnUntraced(function* startWriters(
  guarded: boolean
) {
  const marker = yield* Ref.make(false);
  const read = yield* makeBarrier();
  const save = yield* makeBarrier();
  const erase = yield* makeBarrier();

  const deliverer = yield* Effect.forkScoped(
    Effect.gen(function* deliver() {
      yield* read.arrive;
      const stale = yield* Ref.get(marker);
      yield* save.arrive;
      yield* Ref.update(marker, (current) => (guarded && current) || stale);
    })
  );

  const eraser = yield* Effect.forkScoped(
    erase.arrive.pipe(Effect.andThen(Ref.set(marker, true)))
  );

  const driver: TraceDriver<boolean> = {
    actions: new Map([
      [
        "State::Read",
        () => read.release.pipe(Effect.andThen(save.awaitArrival)),
      ],
      [
        "State::Erase",
        () => erase.release.pipe(Effect.andThen(Fiber.join(eraser))),
      ],
      [
        "State::Save",
        () => save.release.pipe(Effect.andThen(Fiber.join(deliverer))),
      ],
    ]),
    observe: Ref.get(marker),
    project: (step) => step.state.marker === "true",
  };

  return driver;
});

it.layer(spockLayer, { excludeTestServices: true })("trace replay", (test) => {
  test.effect("the same stale save loses an erase only without the guard", () =>
    Effect.gen(function* replayRace() {
      const checker = yield* SpecChecker;
      const result = yield* checker.check(race);
      expect(result).toMatchObject({
        kind: "counterexample",
        violated: "State::Sticky",
      });

      if (result.kind !== "counterexample") {
        return;
      }

      const unguarded = yield* startWriters(false);
      yield* replayTrace(result.trace, unguarded);
      expect(yield* unguarded.observe).toBe(false);

      const guarded = yield* startWriters(true);
      const divergence = yield* Effect.flip(replayTrace(result.trace, guarded));
      expect(divergence._tag).toBe("TraceDivergence");
      expect(divergence).toMatchObject({
        actual: true,
        expected: false,
        index: result.trace.length - 1,
      });
      expect(yield* guarded.observe).toBe(true);
    })
  );
});

it.effect("rejects empty traces and reports the first unmapped action", () =>
  Effect.gen(function* invalidReplay() {
    const driver: TraceDriver<boolean> = {
      actions: new Map(),
      observe: Effect.succeed(false),
      project: (step) => step.state.marker === "true",
    };

    const empty = yield* Effect.flip(replayTrace([], driver));
    expect(empty._tag).toBe("EmptyTrace");

    const missing = yield* Effect.flip(
      replayTrace(
        [
          { index: 0, state: { marker: "false" } },
          { action: "State::Erase", index: 1, state: { marker: "true" } },
        ],
        driver
      )
    );

    expect(missing._tag).toBe("UnmappedAction");
    expect(missing).toMatchObject({
      action: "State::Erase",
      index: 1,
    });
  })
);
