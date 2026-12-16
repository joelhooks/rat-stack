import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  assessEvidenceCompleteness,
  combineGateVerdicts,
  createReadingDecoder,
  evaluateAuthorityPure,
  evaluateGate,
  evaluateVerdictVector,
  gateVerdictAllows,
  isVerifiedReading,
  meet,
  toCountsOnly,
  verifyAuthorityProfile,
  verifyAuthorityVectors,
  verifyVerdictVectors,
} from "@rat-stack/capability/conformance";
import { Effect, FileSystem, Schema } from "effect";

import {
  AuthorityVectors,
  evaluateAuthority,
} from "../src/authority-matrix.js";
import authority from "../vectors/authority-boundary.v1.json" with { type: "json" };
import verdicts from "../vectors/verdict-lattice.v1.json" with { type: "json" };

it.effect(
  "ships only two small JavaScript modules and no external imports",
  () =>
    Effect.gen(function* artifact() {
      const fs = yield* FileSystem.FileSystem;

      const runner = yield* fs.readFileString(
        `${import.meta.dirname}/../dist/conformance.js`
      );

      const lattice = yield* fs.readFileString(
        `${import.meta.dirname}/../dist/verdict.js`
      );

      expect(
        Buffer.byteLength(runner) + Buffer.byteLength(lattice)
      ).toBeLessThan(15_000);

      for (const source of [runner, lattice]) {
        expect(source).not.toMatch(
          /(?:from\s*|require\s*\(\s*|import\s*\(?\s*)["']effect(?:\/|["'])/u
        );
        expect(source).not.toMatch(
          /(?:from\s*|require\s*\(\s*|import\s*\(?\s*)["'](?!\.\/verdict\.js["'])/u
        );
      }
    }).pipe(Effect.provide(NodeServices.layer))
);

it("matches the reference and each published authority decision", () => {
  const cases = Schema.decodeUnknownSync(AuthorityVectors)(authority);
  expect(verifyAuthorityVectors(authority)).toEqual({
    total: 858,
    passed: 858,
    mismatches: [],
  });

  for (const { id, input } of cases) {
    expect(evaluateAuthorityPure(input), id).toBe(evaluateAuthority(input));
  }
});

it("reports stale decisions and rejects missing or repeated coverage", () => {
  const report = verifyAuthorityVectors(authority, (facts) =>
    facts.revocationEpoch === facts.currentRevocationEpoch
      ? evaluateAuthorityPure(facts)
      : "allow"
  );

  expect(report.mismatches.map((m) => m.id)).toEqual([
    "state/stale-epoch",
    "state/revocation-before-denial",
  ]);
  expect(() => verifyAuthorityVectors([])).toThrow("Empty");
  expect(() => verifyVerdictVectors([...verdicts, ...verdicts])).toThrow(
    "repeated"
  );
});

it("checks tenant boundaries with application-defined facts and decisions", () => {
  const local = {
    id: "local",
    input: { tenant: 1, project: 1 },
    expected: "publish",
  };

  const foreign = {
    id: "foreign",
    input: { tenant: 1, project: 2 },
    expected: "isolate",
  };

  const profile = [local, foreign];

  const report = verifyAuthorityProfile(profile, ({ tenant, project }) =>
    tenant === project ? "publish" : "defer"
  );

  expect(report).toEqual({
    total: 2,
    passed: 1,
    mismatches: [{ id: "foreign", expected: "isolate", actual: "defer" }],
  });
  expect(() => verifyAuthorityProfile([], () => true)).toThrow("Empty");
  expect(() => verifyAuthorityProfile([local, local], () => "publish")).toThrow(
    "repeated vector id: local"
  );
  expect(() =>
    verifyAuthorityProfile([{ ...local, id: " " }], () => "publish")
  ).toThrow("Missing");
});

it.prop(
  "reports missing evidence without hiding observed failures or approving inactive gates",
  {
    gates: Schema.Array(
      Schema.Literals(["pass", "fail", "unknown", "retired"])
    ),
  },
  ({ gates }) => {
    const active = gates.filter((gate) => gate !== "retired");
    const observed = active.filter((gate) => gate !== "unknown");
    const allows = active.length > 0 && active.every((gate) => gate === "pass");
    const assessment = assessEvidenceCompleteness(gates);
    expect(assessment.retiredCount).toBe(gates.length - active.length);
    expect(assessment.unknownCount).toBe(active.length - observed.length);
    expect(assessment.observedCount).toBe(observed.length);
    expect(assessment.completeness === "empty").toBe(observed.length === 0);
    expect(assessment.completeness === "complete").toBe(
      active.length > 0 && active.length === observed.length
    );
    expect(assessment.verdict === "fail").toBe(gates.includes("fail"));
    expect(assessment.verdict === "pass").toBe(allows);
    expect(gateVerdictAllows(combineGateVerdicts(gates))).toBe(allows);
  }
);

it("checks every verdict case and detects treating unknown as pass", () => {
  expect(verifyVerdictVectors(verdicts)).toEqual({
    total: 112,
    passed: 112,
    mismatches: [],
  });

  const mutant = verifyVerdictVectors(verdicts, (input) => {
    if (input.op === "combine" && input.values?.includes("unknown") === true) {
      return evaluateVerdictVector({
        ...input,
        values: input.values.map((v) => (v === "unknown" ? "pass" : v)),
      });
    }

    return evaluateVerdictVector(input);
  });

  expect(mutant.mismatches).toContainEqual({
    id: "combine/unknown/pass",
    expected: "unknown",
    actual: "pass",
  });
});

const values = ["pass", "unknown", "fail"] as const;

it("agrees on both groupings and argument orders, including repeated evidence", () => {
  for (const a of values) {
    expect(meet(a, a)).toBe(a);

    for (const b of values) {
      expect(meet(a, b)).toBe(meet(b, a));

      for (const c of values) {
        expect(meet(a, meet(b, c))).toBe(meet(meet(a, b), c));
      }
    }
  }
});

it("accepts only the original reading from this decoder and seals the decision", () => {
  const decoder = createReadingDecoder(
    (n: number) => n,
    (n) => (n === 0 ? "pass" : "fail")
  );

  const other = createReadingDecoder(
    (n: number) => n,
    () => "pass"
  );

  const reading = decoder.read(0);
  expect(isVerifiedReading(reading)).toBe(true);
  expect(Object.isFrozen(reading)).toBe(true);
  expect(evaluateGate(decoder, reading)).toBe("pass");
  expect(evaluateGate(decoder, decoder.read(1))).toBe("fail");
  expect(evaluateGate(decoder, other.read(1))).toBe("unknown");

  for (const fake of [
    { value: 0, verdict: "pass" },
    { ...reading },
    structuredClone(reading),
    null,
    undefined,
  ]) {
    expect(isVerifiedReading(fake)).toBe(false);
    expect(evaluateGate(decoder, fake)).toBe("unknown");
  }
});

it("emits only verdict counts and preserves absent observations", () => {
  const rows = values.map((verdict) => ({
    verdict,
    email: "reader@example.org",
    raw: { row: 42 },
  }));

  expect(toCountsOnly(rows)).toStrictEqual({ pass: 1, fail: 1, unknown: 1 });
  expect(toCountsOnly([])).toBeUndefined();
});
