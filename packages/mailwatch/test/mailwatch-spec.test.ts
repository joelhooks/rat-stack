import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { ProofChecker, SpecChecker, spockLayer } from "@rat-stack/spec";
import { Config, Effect, FileSystem, Layer } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const module = "Mailwatch";

const budget = "20 seconds";

const readSpec = FileSystem.FileSystem.use((fs) =>
  fs.readFileString(`${import.meta.dirname}/../spec/Mailwatch.spock`)
);

const hasSolver = ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
  spawner.exitCode(ChildProcess.make("z3", ["-version"]))
).pipe(Effect.isSuccess);

const bounded = [
  ["arrival_order", 2],
  ["watch_options", 800],
] as const;

const proofs = [
  ["safe", "keeps custody and fire IDs across any number of crashes"],
  ["arrival_order", "fires late arrivals and never the baseline"],
  ["watch_options", "applies every selector, deadline and reply combination"],
] as const;

const weakened = [
  ["EarlyAdvance", "State::conservation"],
  ["ForgetPending", "State::conservation"],
  ["NewFireId", "State::stable_retry"],
  ["DateOrdered", "Selection::delayed_mail_fires"],
  ["IncludeBaseline", "Selection::quiet_baseline"],
  ["IgnoreTerms", "WatchOptions::selection"],
  ["RequireBothTerms", "WatchOptions::selection"],
  ["IgnoreExclusion", "WatchOptions::selection"],
  ["IncludeInvites", "WatchOptions::explicit_deadline"],
  ["IgnoreLateReply", "WatchOptions::explicit_deadline"],
  ["CountFutureReply", "WatchOptions::explicit_deadline"],
  ["ImplicitDeadline", "WatchOptions::explicit_deadline"],
] as const;

it.layer(Layer.merge(NodeServices.layer, spockLayer), {
  excludeTestServices: true,
})("Mailwatch protocol", (test) => {
  for (const [model, distinct] of bounded) {
    test.effect(`${model} exhausts its ${distinct} distinct states`, () =>
      Effect.gen(function* exhaust() {
        const spec = yield* readSpec;

        const outcome = yield* SpecChecker.use((checker) =>
          checker.check({ budget, model, module, spec })
        );

        expect(outcome).toMatchObject({ kind: "checked", distinct });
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

  for (const [model, claim] of proofs) {
    test.effect(`${model} ${claim}`, () =>
      Effect.gen(function* induction() {
        const spec = yield* readSpec;
        const ci = yield* Config.String("CI").pipe(Config.withDefault("false"));

        const result = yield* ProofChecker.use((checker) =>
          checker.prove({ budget, model, module, spec })
        );

        if (ci !== "true" && !(yield* hasSolver)) {
          expect(result.kind === "notChecked" && result.reason).toContain("z3");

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
  }
});
