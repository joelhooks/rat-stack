import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { SpecChecker, spockLayer } from "@rat-stack/spec";
import { Effect, FileSystem, Layer, Path } from "effect";

const check = Effect.fnUntraced(function* check(model: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const spec = yield* fs.readFileString(
    path.resolve(import.meta.dirname, "../spec/TraceCost.spock")
  );

  return yield* SpecChecker.use((checker) =>
    checker.check({ budget: "20 seconds", model, module: "TraceCost", spec })
  );
});

it.layer(Layer.merge(NodeServices.layer, spockLayer), {
  excludeTestServices: true,
})("trace exporter", (test) => {
  test.effect("exhausts all deliveries and caller declarations", () =>
    Effect.gen(function* safe() {
      expect(yield* check("safe")).toMatchObject({
        kind: "checked",
        distinct: 6600,
      });
    })
  );

  for (const model of [
    "SumAll",
    "NoDedup",
    "TrustAgent",
    "IgnoreParent",
    "IgnoreConflict",
    "IgnoreNesting",
    "IgnoreEmptyAgent",
    "FalseSeparate",
    "FalseUnchecked",
  ]) {
    test.effect(`finds a mispriced trace for ${model}`, () =>
      Effect.gen(function* weakened() {
        const result = yield* check(model);
        expect(result.kind).toBe("counterexample");

        if (result.kind === "counterexample") {
          expect(result.violated).toContain("priced_calls_once");
        }
      })
    );
  }
});
