import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { ProofChecker, SpecChecker, spockLayer } from "@rat-stack/spec";
import { Config, Effect, FileSystem, Layer } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const module = "Decision";

const budget = "20 seconds";

const readSpec = FileSystem.FileSystem.use((fs) =>
  fs.readFileString(`${import.meta.dirname}/../spec/Decision.spock`)
);

const hasSolver = ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
  spawner.exitCode(ChildProcess.make("z3", ["-version"]))
).pipe(Effect.isSuccess);

const bounded = [
  ["safe", 1134],
  ["replay_safe_host", 1236],
] as const;

const weakened = [
  ["NoOwnerCheck", "State::one_recorded_answer"],
  ["FreshKeyOnRetry", "State::retry_keeps_key"],
  ["OptimisticAccept", "State::accepted_needs_evidence"],
  ["AdmissionAsRecorded", "State::recorded_matches_owner"],
  ["AcceptStaleReply", "State::lower_revision_ignored"],
  ["EchoCancelsUndo", "State::echo_keeps_undo"],
  ["UndoIgnoresRevision", "State::undo_spares_newer_answer"],
  ["UnknownAsNotApplied", "State::unknown_blocks_unsafe_resend"],
] as const;

it.layer(Layer.merge(NodeServices.layer, spockLayer), {
  excludeTestServices: true,
})("Decision protocol", (test) => {
  for (const [model, distinct] of bounded) {
    test.effect(`${model} exhausts its ${distinct} distinct states`, () =>
      Effect.gen(function* exhaust() {
        const spec = yield* readSpec;

        const outcome = yield* SpecChecker.use((checker) =>
          checker.check({ budget, model, module, spec })
        );

        expect(outcome).toMatchObject({ distinct, kind: "checked" });
      })
    );
  }

  for (const [model, violated] of weakened) {
    test.effect(`${model} breaks ${violated}`, () =>
      Effect.gen(function* weaken() {
        const spec = yield* readSpec;

        const outcome = yield* SpecChecker.use((checker) =>
          checker.check({ budget, model, module, spec })
        );

        expect(outcome).toMatchObject({ kind: "counterexample", violated });
      })
    );
  }

  test.effect("keeps all eight invariants for any number of revisions", () =>
    Effect.gen(function* induction() {
      const spec = yield* readSpec;
      const ci = yield* Config.String("CI").pipe(Config.withDefault("false"));

      const result = yield* ProofChecker.use((checker) =>
        checker.prove({ budget, model: "unbounded_proof", module, spec })
      );

      if (ci !== "true" && !(yield* hasSolver)) {
        expect(result.kind === "notChecked" && result.reason).toContain("z3");

        return;
      }

      expect(result).toMatchObject({
        backend: "spock-z3",
        kind: "proved",
        missing: 0,
        omitted: 0,
      });
    })
  );
});
