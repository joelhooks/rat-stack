import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { SpecChecker, spockLayer } from "@rat-stack/spec";
import { Effect, FileSystem, Layer } from "effect";

it.layer(Layer.merge(NodeServices.layer, spockLayer), {
  excludeTestServices: true,
})("draft protocol", (test) => {
  for (const model of ["safe", "Stale", "Revoked", "Double"]) {
    test.effect(model, () =>
      Effect.gen(function* check() {
        const fs = yield* FileSystem.FileSystem;

        const spec = yield* fs.readFileString(
          `${import.meta.dirname}/../spec/BroadcastDraft.spock`
        );

        const checker = yield* SpecChecker;

        const outcome = yield* checker.check({
          module: "BroadcastDraft",
          model,
          spec,
          budget: "5 seconds",
        });

        expect(outcome).toMatchObject(
          model === "safe"
            ? { kind: "checked", distinct: 12 }
            : {
                kind: "counterexample",
                violated:
                  model === "Double" ? "State::once" : "State::approved",
              }
        );
      })
    );
  }
});
