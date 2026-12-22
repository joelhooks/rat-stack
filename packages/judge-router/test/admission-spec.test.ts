import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { ProofChecker, SpecChecker, spockLayer } from "@rat-stack/spec";
import { Config, Effect, FileSystem, Layer, Match, Path } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  DEFAULT_JEV_MODEL,
  Judge,
  ReceiptSink,
  makeJudgeRouter,
  memoryAdmissionLedgerLayer,
} from "../src/index.js";
import { makeBaseEvent, syntheticRouterSpec } from "./fixture.js";

const protocolLayer = Layer.merge(NodeServices.layer, spockLayer);

const moduleName = "JudgeAdmission";

const budget = "20 seconds";

const weakenedModels = [
  ["MissingClaimLock", "at_most_one_paid_call_per_identity"],
  ["RetryOnPending", "at_most_one_paid_call_per_identity"],
  ["RetryOnRateLimit", "rate_limit_stops_calls"],
  ["ExceedPassCap", "pass_cap_enforced"],
  ["CallJudgeOnSingleton", "singleton_never_calls_judge"],
  ["ShadowOverridesLive", "shadow_never_overrides_live"],
] as const;

const readSpec = Effect.gen(function* readSpec() {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  return yield* fs.readFileString(
    path.resolve(import.meta.dirname, "../spec/JudgeAdmission.spock")
  );
});

const hasSolver = ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
  spawner.exitCode(ChildProcess.make("z3", ["-version"]))
).pipe(Effect.isSuccess);

describe("JudgeAdmission Spock protocol", () => {
  it.layer(protocolLayer, { excludeTestServices: true })(
    "model checking",
    (test) => {
      test.effect(
        "verifies the safe admission model exhaustively with zero violations",
        () =>
          Effect.gen(function* verifySafe() {
            const spec = yield* readSpec;

            const result = yield* SpecChecker.use((checker) =>
              checker.check({ budget, model: "safe", module: moduleName, spec })
            );

            const status = Match.value(result).pipe(
              Match.discriminatorsExhaustive("kind")({
                checked: (checked) => ({
                  distinct: checked.distinct,
                  kind: "checked" as const,
                }),
                counterexample: () => ({
                  distinct: 0,
                  kind: "counterexample" as const,
                }),
                notChecked: () => ({
                  distinct: 0,
                  kind: "notChecked" as const,
                }),
              })
            );

            expect(status.kind).toBe("checked");
            expect(status.distinct).toBeGreaterThan(0);
          })
      );

      test.effect(
        "preserves every admission invariant for any nonnegative pass cap and router mode",
        () =>
          Effect.gen(function* induction() {
            const spec = yield* readSpec;

            const ci = yield* Config.String("CI").pipe(
              Config.withDefault("false")
            );

            const result = yield* ProofChecker.use((checker) =>
              checker.prove({
                budget,
                model: "unbounded_proof",
                module: moduleName,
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
          })
      );

      for (const [model, expectedInvariant] of weakenedModels) {
        test.effect(`weakened model ${model} breaks ${expectedInvariant}`, () =>
          Effect.gen(function* verifyWeakened() {
            const spec = yield* readSpec;

            const result = yield* SpecChecker.use((checker) =>
              checker.check({ budget, model, module: moduleName, spec })
            );

            const violation = Match.value(result).pipe(
              Match.discriminatorsExhaustive("kind")({
                checked: () => null,
                counterexample: (ce) => ce.violated ?? null,
                notChecked: () => null,
              })
            );

            expect(violation).toContain(expectedInvariant);
          })
        );
      }
    }
  );

  it.effect(
    "concurrent fibers claiming the same admission identity invoke Judge at most once",
    () =>
      Effect.gen(function* verifyConcurrentClaim() {
        let judgeCalls = 0;

        const layer = Layer.mergeAll(
          Judge.testLayer(() => {
            judgeCalls += 1;

            return Effect.succeed({
              answers: {
                dispatch_tier: {
                  choice: "now",
                  confidence: 0.9,
                  probabilities: { check_in: 0.1, now: 0.9 },
                  type: "choice",
                },
              },
              inputTokens: 40,
              latencyMs: 5,
              model: DEFAULT_JEV_MODEL,
              outputTokens: 8,
              requestId: `req-concurrent-${judgeCalls}`,
            });
          }),
          memoryAdmissionLedgerLayer,
          ReceiptSink.noop
        );

        const router = makeJudgeRouter(syntheticRouterSpec);

        const event = makeBaseEvent({
          facts: { dueBeforeReview: true, needsOwner: true },
          sourceRevision: "rev-race-1",
        });

        const results = yield* Effect.all(
          [
            router.route(event, { mode: "shadow", passId: "pass-race" }),
            router.route(event, { mode: "shadow", passId: "pass-race" }),
            router.route(event, { mode: "shadow", passId: "pass-race" }),
          ],
          { concurrency: "unbounded" }
        ).pipe(Effect.provide(layer));

        expect(judgeCalls).toBe(2);

        const scoredCount = results.filter(
          (item) => item.receipt.judgeStatus === "scored"
        ).length;

        expect(scoredCount).toBe(1);
      })
  );
});
