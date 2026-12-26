import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { buildEpistemicTelemetry, verifySpecLedger } from "@rat-stack/spec";
import { Effect } from "effect";

import { readSpecSources } from "../../../scripts/spec-sources.ts";

it.effect(
  "SPEC.md links every principle and cites existing checks for each law",
  () =>
    Effect.gen(function* verifyRepository() {
      const sources = yield* readSpecSources();
      const report = verifySpecLedger(sources.markdown, sources);
      expect(report.failures).toEqual([]);
      expect(report.laws).toBe(7);
      expect(report.principles).toBe(41);
      expect(report.rules).toBeGreaterThan(0);
    }).pipe(Effect.provide(NodeServices.layer))
);

it.effect(
  "reports the audited theorems, portable cases and evidence for each law",
  () =>
    Effect.gen(function* liveTelemetry() {
      const sources = yield* readSpecSources();
      const report = yield* buildEpistemicTelemetry(sources);
      expect(report.leanTheorems.count).toBe(26);
      expect(report.portableVectors).toMatchObject({
        authorityBoundary: 858,
        verdictLattice: 112,
        total: 1479,
      });
      expect(
        report.portableVectors.suites.map(({ source, cases }) => [
          source,
          cases,
        ])
      ).toEqual([
        ["packages/capability/vectors/authority-boundary.v1.json", 858],
        ["packages/capability/vectors/verdict-lattice.v1.json", 112],
        ["packages/decision/vectors/decision.v1.json", 64],
        ["packages/decision-domain/vectors/decision-domain.v1.json", 143],
        ["packages/iphone/vectors/act-location.v2.json", 100],
        ["packages/iphone/vectors/read.v1.json", 13],
        ["packages/judge-router/vectors/route.v1.json", 23],
        ["packages/loops/vectors/decide.v1.json", 30],
        ["packages/mailwatch/vectors/replay.v1.json", 33],
        ["packages/private-wiki/vectors/access-gate.v1.json", 29],
        ["packages/tarpit/vectors/tarpit.v1.json", 58],
        ["packages/x/vectors/read.v1.json", 16],
      ]);
      expect(report.spockSpecifications.count).toBe(12);
      expect(report.evidenceCounts).toEqual({
        proved: 18,
        "bounded-checked": 5,
        "property-tested": 11,
        "lint-fenced": 3,
        "review-only": 2,
        "not-checked": 16,
      });

      for (const law of Object.values(report.byLaw)) {
        expect(law.declaresNotChecked).toBe(true);
      }
    }).pipe(Effect.provide(NodeServices.layer))
);
