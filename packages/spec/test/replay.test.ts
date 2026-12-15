import { expect, it } from "@effect/vitest";
import { Effect, Fiber, Ref } from "effect";

import {
  makeBarrier,
  replayTrace,
  SpecChecker,
  tlaTsLayer,
} from "../src/index.js";
import type { TraceDriver } from "../src/index.js";

const race = {
  budget: "20 seconds",
  cfg: "INIT Init\nNEXT Next\nINVARIANT Sticky\nCHECK_DEADLOCK FALSE",
  module: "EraseRace",
  spec: String.raw`---- MODULE EraseRace ----
VARIABLES marker, erased, read, saved, stale
Init == /\ marker = FALSE /\ erased = FALSE
        /\ read = FALSE /\ saved = FALSE /\ stale = FALSE
Read == /\ ~read /\ read' = TRUE /\ stale' = marker
        /\ UNCHANGED <<marker, erased, saved>>
Erase == /\ ~erased /\ marker' = TRUE /\ erased' = TRUE
         /\ UNCHANGED <<read, saved, stale>>
Save == /\ read /\ ~saved /\ marker' = stale /\ saved' = TRUE
        /\ UNCHANGED <<read, erased, stale>>
Next == Read \/ Erase \/ Save
Sticky == erased => marker
====`,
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
      ["Read", () => read.release.pipe(Effect.andThen(save.awaitArrival))],
      ["Erase", () => erase.release.pipe(Effect.andThen(Fiber.join(eraser)))],
      ["Save", () => save.release.pipe(Effect.andThen(Fiber.join(deliverer)))],
    ]),
    observe: Ref.get(marker),
    project: (step) => step.state.marker === "TRUE",
  };

  return driver;
});

it.layer(tlaTsLayer, { excludeTestServices: true })("trace replay", (test) => {
  test.effect("the same stale save loses an erase only without the guard", () =>
    Effect.gen(function* replayRace() {
      const checker = yield* SpecChecker;
      const result = yield* checker.check(race);
      expect(result).toMatchObject({
        kind: "counterexample",
        violated: "Sticky",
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
      project: (step) => step.state.marker === "TRUE",
    };

    const empty = yield* Effect.flip(replayTrace([], driver));
    expect(empty._tag).toBe("EmptyTrace");

    const missing = yield* Effect.flip(
      replayTrace(
        [
          { index: 0, state: { marker: "FALSE" } },
          { action: "Erase", index: 1, state: { marker: "TRUE" } },
        ],
        driver
      )
    );

    expect(missing._tag).toBe("UnmappedAction");
    expect(missing).toMatchObject({
      action: "Erase",
      index: 1,
    });
  })
);
