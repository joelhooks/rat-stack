import { expect, it } from "@effect/vitest";
import { ProofChecker } from "@rat-stack/spec";
import { Config, Effect, FileSystem, Path } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { protocolLayer } from "./fixtures/protocol-spec.js";

const proofs = [
  ["SharedAlarm", "keeps obligations armed for every positive deadline limit"],
  ["AuthorityBoundary", "enforces current authority on every modeled surface"],
  ["AuthorityBoundaryApproval", "rechecks authority after approval"],
  ["JoinIntakeSweepRace", "keeps returned pending work findable after cleanup"],
  [
    "JoinIntakeOutbox",
    "preserves indexed or recoverable work for every positive revision limit",
  ],
  [
    "JoinIntake",
    "preserves safety for all nonnegative crash, retry and outage limits",
  ],
] as const;

const sources = Effect.gen(function* sources() {
  const files = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  return {
    SharedAlarm: files.readFileString(
      path.resolve(import.meta.dirname, "../spec/SharedAlarm.spock")
    ),
    AuthorityBoundary: files.readFileString(
      path.resolve(import.meta.dirname, "../spec/AuthorityBoundary.spock")
    ),
    AuthorityBoundaryApproval: files.readFileString(
      path.resolve(
        import.meta.dirname,
        "../spec/AuthorityBoundaryApproval.spock"
      )
    ),
    JoinIntakeSweepRace: files.readFileString(
      path.resolve(import.meta.dirname, "../spec/JoinIntakeSweepRace.spock")
    ),
    JoinIntakeOutbox: files.readFileString(
      path.resolve(import.meta.dirname, "../spec/JoinIntakeOutbox.spock")
    ),
    JoinIntake: files.readFileString(
      path.resolve(import.meta.dirname, "../spec/JoinIntake.spock")
    ),
  };
});

const hasSolver = ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
  spawner.exitCode(ChildProcess.make("z3", ["-version"]))
).pipe(Effect.isSuccess);

it.layer(protocolLayer, { excludeTestServices: true })(
  "protocol induction",
  (test) => {
    for (const [module, claim] of proofs) {
      test.effect(`${module} ${claim}`, () =>
        Effect.gen(function* induction() {
          const specifications = yield* sources;
          const spec = yield* specifications[module];

          const ci = yield* Config.String("CI").pipe(
            Config.withDefault("false")
          );

          const result = yield* ProofChecker.use((checker) =>
            checker.prove({
              budget: "20 seconds",
              model: "unbounded_proof",
              module,
              spec,
            })
          );

          if (ci !== "true" && !(yield* hasSolver)) {
            expect(result.kind === "notChecked" && result.reason).toContain(
              "z3"
            );

            return;
          }

          expect(result).toMatchObject({
            kind: "proved",
            backend: "spock-z3",
            missing: 0,
            omitted: 0,
          });
          expect(
            result.kind === "proved" && result.obligations
          ).toBeGreaterThan(0);
        })
      );
    }
  }
);
