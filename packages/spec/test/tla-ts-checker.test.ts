import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { ProofChecker, SpecChecker, tlaTsLayer } from "../src/index.js";

const toggle = {
  budget: "20 seconds",
  cfg: "INIT Init\nNEXT Next\nINVARIANT BooleanFlag",
  module: "Toggle",
  spec: String.raw`---- MODULE Toggle ----
VARIABLE flag
Init == flag = FALSE
SetFlag == /\ ~flag /\ flag' = TRUE
ClearFlag == /\ flag /\ flag' = FALSE
Next == SetFlag \/ ClearFlag
BooleanFlag == flag \in BOOLEAN
AlwaysClear == ~flag
EventuallyStaysSet == <>[]flag
====`,
} as const;

const retention = {
  budget: "20 seconds",
  module: "Retention",
  spec: String.raw`---- MODULE Retention ----
EXTENDS Integers, TLAPS
Earlier(a, b) == IF a <= b THEN a ELSE b
THEOREM Monotone == \A a, b \in Int : Earlier(a, b) <= a
BY SMTT(1) DEF Earlier
====`,
} as const;

it.layer(tlaTsLayer, { excludeTestServices: true })("tla-ts", (test) => {
  test.effect("requires a TLA+ configuration before starting a search", () =>
    Effect.gen(function* missingConfig() {
      const checker = yield* SpecChecker;
      const { module, spec, budget } = toggle;
      const result = yield* checker.check({ module, spec, budget });
      expect(result.kind === "notChecked" && result.reason).toContain("cfg");
    })
  );

  test.effect("explores both values and finishes the queue", () =>
    Effect.gen(function* complete() {
      const checker = yield* SpecChecker;
      const result = yield* checker.check(toggle);
      expect(result).toMatchObject({ distinct: 2, kind: "checked" });
      expect(result.kind === "checked" && result.generated).toBeGreaterThan(1);
    })
  );

  test.effect(
    "an empty initial state space leaves the invariant unchecked",
    () =>
      Effect.gen(function* emptySearch() {
        const checker = yield* SpecChecker;

        const result = yield* checker.check({
          ...toggle,
          spec: toggle.spec.replace("flag = FALSE", String.raw`flag \in {}`),
        });

        expect(result).toMatchObject({ kind: "notChecked" });
      })
  );

  test.effect("keeps the named transition and both state snapshots", () =>
    Effect.gen(function* violation() {
      const checker = yield* SpecChecker;

      const result = yield* checker.check({
        ...toggle,
        cfg: toggle.cfg.replace("BooleanFlag", "AlwaysClear"),
      });

      expect(result).toMatchObject({
        kind: "counterexample",
        trace: [
          { index: 0, state: { flag: "FALSE" } },
          { action: "SetFlag", index: 1, state: { flag: "TRUE" } },
        ],
        violated: "AlwaysClear",
      });
    })
  );

  test.effect("preserves the start of a temporal counterexample cycle", () =>
    Effect.gen(function* liveness() {
      const checker = yield* SpecChecker;

      const result = yield* checker.check({
        ...toggle,
        cfg: "INIT Init\nNEXT Next\nPROPERTY EventuallyStaysSet",
      });

      expect(result).toMatchObject({
        kind: "counterexample",
        kindDetail: "liveness-violation",
        violated: "EventuallyStaysSet",
      });

      if (result.kind === "counterexample") {
        expect(result.loopStart).toBeGreaterThanOrEqual(0);
        expect(result.loopStart).toBeLessThan(result.trace.length);
      }
    })
  );

  test.effect(
    "distinguishes invalid input and a stopped search from success",
    () =>
      Effect.gen(function* incomplete() {
        const checker = yield* SpecChecker;
        const malformed = yield* checker.check({ ...toggle, spec: "invalid" });
        const stopped = yield* checker.check({ ...toggle, budget: "1 millis" });
        expect(malformed.kind === "notChecked" && malformed.reason).toContain(
          "TlaSyntaxError"
        );
        expect(stopped.kind === "notChecked" && stopped.reason).toContain(
          "budget"
        );
      })
  );

  test.effect("stops CPU-bound exploration after the runner has started", () =>
    Effect.gen(function* interruptSearch() {
      const checker = yield* SpecChecker;

      const stopped = yield* checker.check({
        budget: "1 second",
        cfg: "INIT Init\nNEXT Next",
        module: "Counter",
        spec: `---- MODULE Counter ----
EXTENDS Naturals
VARIABLE n
Init == n = 0
Next == n' = (n + 1) % 10000000
====`,
      });

      expect(stopped.kind === "notChecked" && stopped.reason).toContain(
        "budget"
      );
    })
  );

  test.effect(
    "proves that choosing the earlier deadline never extends retention",
    () =>
      Effect.gen(function* monotone() {
        const checker = yield* ProofChecker;
        const result = yield* checker.prove(retention);
        expect(result).toMatchObject({
          backend: "tla-ts",
          kind: "proved",
          missing: 0,
          omitted: 0,
        });
        expect(
          result.kind === "proved" && result.obligations
        ).toBeGreaterThanOrEqual(1);
      })
  );

  test.effect(
    "cannot prove strict shortening when the deadlines can coincide",
    () =>
      Effect.gen(function* strict() {
        const checker = yield* ProofChecker;

        const result = yield* checker.prove({
          ...retention,
          spec: retention.spec.replace(
            "Earlier(a, b) <= a",
            "Earlier(a, b) < a"
          ),
        });

        expect(result).toMatchObject({
          kind: "unproved",
          missing: 0,
          omitted: 0,
        });
        expect(result.kind === "unproved" && result.failed).toBeGreaterThan(0);
      })
  );

  test.effect(
    "refuses missing and omitted proofs even when another theorem passes",
    () =>
      Effect.gen(function* incompleteProofs() {
        const checker = yield* ProofChecker;

        const result = yield* checker.prove({
          ...retention,
          spec: retention.spec.replace(
            "====",
            "THEOREM Absent == TRUE\nTHEOREM Skipped == TRUE OMITTED\n===="
          ),
        });

        expect(result).toMatchObject({
          failed: 0,
          kind: "unproved",
          missing: 1,
          omitted: 1,
        });
      })
  );
});
