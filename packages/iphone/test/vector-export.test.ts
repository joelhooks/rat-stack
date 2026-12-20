import { expect, it } from "@effect/vitest";
import legacy from "@rat-stack/iphone/vectors/act-location.v1.json" with { type: "json" };
import vectors from "@rat-stack/iphone/vectors/act-location.v2.json" with { type: "json" };

it("the public vector export serves the versioned action suite", () => {
  expect(legacy.version).toBe(1);
  expect(vectors.version).toBe(2);
  expect(vectors.cases.length).toBeGreaterThan(0);
});
