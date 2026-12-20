import { expect, it } from "@effect/vitest";
import vectors from "@rat-stack/iphone/vectors/act-location.v1.json" with { type: "json" };

it("the public vector export serves the versioned action suite", () => {
  expect(vectors.version).toBe(1);
  expect(vectors.cases.length).toBeGreaterThan(0);
});
