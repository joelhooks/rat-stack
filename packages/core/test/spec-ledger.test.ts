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
      expect(report.portableVectors).toEqual({
        authorityBoundary: 858,
        verdictLattice: 112,
        total: 970,
      });
      expect(report.evidenceCounts).toEqual({
        proved: 4,
        "bounded-checked": 12,
        "property-tested": 7,
        "lint-fenced": 3,
        "review-only": 1,
        "not-checked": 16,
      });

      for (const law of Object.values(report.byLaw)) {
        expect(law.declaresNotChecked).toBe(true);
      }
    }).pipe(Effect.provide(NodeServices.layer))
);
