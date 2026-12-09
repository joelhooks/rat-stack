import { expect, it } from "@effect/vitest";
import { Schema } from "effect";

import { rateLimitNamespaceIds } from "../src/rate-limits.js";
import {
  swagSubmitDeclaration,
  swagSubmitNamespaceId,
} from "../src/swag/swag-limits.js";

const Stage = Schema.String.check(
  Schema.isMinLength(1),
  Schema.makeFilter((stage) => stage !== "prod")
);

const existingBlocksEnd = 1_000_000 + 100_000_000 * 4;

it("production swag submissions take the next fixed namespace", () => {
  expect(swagSubmitNamespaceId("prod")).toBe(1005);
  expect(Object.values(rateLimitNamespaceIds("prod"))).not.toContain(1005);
  expect(swagSubmitDeclaration("prod").simple).toEqual({
    limit: 20,
    period: 60,
  });
});

it.prop(
  "a non-production swag namespace never meets any stage's existing block and fits a signed 32-bit id",
  { left: Stage, right: Stage },
  ({ left, right }) => {
    const swag = swagSubmitNamespaceId(left);

    expect(swag).toBe(swagSubmitNamespaceId(left));
    expect(swag).toBeLessThan(2 ** 31);
    expect(Object.values(rateLimitNamespaceIds(right))).not.toContain(swag);
    expect(Object.values(rateLimitNamespaceIds("prod"))).not.toContain(swag);
    expect(swag).toBeGreaterThanOrEqual(existingBlocksEnd);
  }
);
