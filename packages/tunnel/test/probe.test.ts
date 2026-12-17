import { expect, it } from "vitest";

import {
  classifyProbe,
  parseProbeArgs,
  probeCases,
  requestTarget,
} from "../scripts/probe.js";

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

it("sends every refused pairing path byte-exact, by GET and POST", () => {
  const cases = probeCases({ health: false, pairPrefix: "/v1" });
  const origin = new URL("https://sync.example.com");

  for (const path of [
    "/v1/pair",
    "//v1/pair",
    "/v1/%70air",
    "/v1//pair",
    "/v1/pair?x",
  ]) {
    for (const method of ["GET", "POST"]) {
      const item = cases.find(
        (candidate) => candidate.path === path && candidate.method === method
      );

      expect(item?.status).toBe(404);
      expect(requestTarget(origin, path).path).toBe(path);
    }
  }
});

it("refuses every non-GET health method and every health look-alike", () => {
  const refused = probeCases({ health: true, pairPrefix: undefined }).filter(
    (item) => item.path.startsWith("/health") && item.status === 404
  );

  expect(
    new Set(refused.map(({ method, path }) => [method, path].join(" ")))
  ).toEqual(
    new Set([
      "HEAD /health",
      "POST /health",
      "PUT /health",
      "DELETE /health",
      "GET /healthz",
      "GET /health/x",
      "GET /health/../v1/pair",
      "GET /health%2f..%2fv1%2fpair",
    ])
  );
});

it.each([
  [["https://sync.example.com"], true],
  [["https://sync.example.com", "--health", "--pair-path", "/v1"], true],
  [["https://sync.example.com/"], false],
  [["http://sync.example.com"], false],
  [["https://sync.example.com", "--pair-path", "v1"], false],
  [["https://sync.example.com", "--pair-path", "/v1/../x"], false],
  [["https://sync.example.com", "--health", "--health"], false],
])("parses %j as valid: %s", (args, valid) => {
  expect(parseProbeArgs(args) !== null).toBe(valid);
});
