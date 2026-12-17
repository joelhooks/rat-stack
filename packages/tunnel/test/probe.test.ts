import { expect, it } from "vitest";

import { classifyProbe } from "../scripts/probe.js";

it.each([
  {
    actual: 404,
    expected: 404,
    cacheStatus: "DYNAMIC",
    cacheControl: undefined,
    verdict: "WARN",
  },
  {
    actual: 404,
    expected: 404,
    cacheStatus: "BYPASS",
    cacheControl: "private, no-store",
    verdict: "PASS",
  },
  {
    actual: 404,
    expected: 404,
    cacheStatus: "HIT",
    cacheControl: "private, no-store",
    verdict: "FAIL",
  },
  {
    actual: 404,
    expected: 404,
    cacheStatus: undefined,
    cacheControl: undefined,
    verdict: "FAIL",
  },
  {
    actual: 200,
    expected: 404,
    cacheStatus: "DYNAMIC",
    cacheControl: undefined,
    verdict: "FAIL",
  },
  {
    actual: 200,
    expected: 200,
    cacheStatus: "DYNAMIC",
    cacheControl: "no-store",
    verdict: "FAIL",
  },
  {
    actual: 200,
    expected: 200,
    cacheStatus: "DYNAMIC",
    cacheControl: "Private, No-Store",
    verdict: "PASS",
  },
])(
  "HTTP $actual/$expected with cache $cacheStatus and policy $cacheControl reports $verdict",
  ({ verdict, ...reading }) => {
    expect(classifyProbe(reading).outcome).toBe(verdict);
  }
);
