import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { buildEpistemicTelemetry } from "../src/index.js";

const markdown = [
  "## 1. Evidence",
  "- `proved`",
  "- `lint-fenced`",
  "- `not-checked`",
  "## 2. Principles",
  "[Verify](verify.md)",
  "## 3. Laws",
  ...Array.from({ length: 7 }, (_, i) => `### L${i + 1}. Obligation`),
  "## 4. Rules",
  "Use `floatingEffect`.",
  "## 5. Evidence",
  "- **L1 and L2, `proved` for the model.** [Model](model.lean) **`not-checked`** in production.",
  "- **L3, `lint-fenced` and `proved`.** [More](model.lean#details)",
  "- **L4 and L5, delivery.**",
  "  Production remains `not-checked`.",
  "- **L6 and L7, `lint-fenced`.** [Protocol](model.spock)",
  "## 6. Appendix",
  "- **L7, `proved`.**",
].join("\n");

const vector = { id: "a", input: { op: "allows" }, expected: false };

const authority = {
  source: "packages/capability/vectors/authority-boundary.v1.json",
  json: JSON.stringify([vector]),
  runner: "packages/capability/test/conformance.test.ts",
};

const verdict = {
  source: "packages/capability/vectors/verdict-lattice.v1.json",
  json: JSON.stringify([vector, { ...vector, id: "b" }]),
  runner: "packages/capability/test/conformance.test.ts",
};

const reads = {
  source: "packages/sample/vectors/read.v2.json",
  json: JSON.stringify({ version: 2, cases: [vector] }),
  runner: "packages/sample/test/conformance.test.ts",
};

const sources = {
  markdown,
  principles: ["verify.md"],
  files: new Set(["verify.md", "model.lean", "model.spock"]),
  rules: new Set(["floatingEffect"]),
  shelfAudit: "import Shelf.Proofs\n#print axioms Shelf.inventory",
  capabilityAudit:
    "#print axioms Verdict.unknown\n#print axioms Authority.allow",
  specifications: ["model.spock"],
  vectorSuites: [authority, verdict, reads],
};

it.effect(
  "counts each badge once and attributes shared evidence to each named law",
  () =>
    Effect.gen(function* summarize() {
      const report = yield* buildEpistemicTelemetry(sources);
      expect(report.schemaVersion).toBe(1);
      expect(report.ledger).toEqual({
        principles: 1,
        laws: 7,
        links: 4,
        uniqueTargets: 3,
        ruleIdentifiers: 1,
      });
      expect(report.evidenceCounts).toEqual({
        proved: 2,
        "lint-fenced": 2,
        "not-checked": 2,
        "review-only": 0,
        "bounded-checked": 0,
        "property-tested": 0,
      });
      expect(report.byLaw.L2).toEqual({
        tiers: ["proved", "not-checked"],
        declaresNotChecked: true,
      });
      expect(report.byLaw.L3).toEqual({
        tiers: ["proved", "lint-fenced"],
        declaresNotChecked: false,
      });
      expect(report.leanTheorems).toEqual({
        count: 3,
        names: ["Shelf.inventory", "Verdict.unknown", "Authority.allow"],
      });
      expect(report.portableVectors).toEqual({
        authorityBoundary: 1,
        verdictLattice: 2,
        suites: [
          { source: authority.source, runner: authority.runner, cases: 1 },
          { source: verdict.source, runner: verdict.runner, cases: 2 },
          { source: reads.source, runner: reads.runner, cases: 1 },
        ],
        total: 4,
      });
      expect(report.spockSpecifications).toEqual({
        count: 1,
        files: ["model.spock"],
      });
    })
);

for (const [reason, drift] of [
  ["broken link", { files: new Set(["verify.md"]) }],
  ["missing principle", { principles: ["verify.md", "added.md"] }],
  ["unknown rule", { rules: new Set<string>() }],
  [
    "unknown badge",
    { markdown: markdown.replace("**`not-checked`**", "**`assumed`**") },
  ],
  [
    "missing law definition",
    { markdown: markdown.replace("### L7.", "### Missing.") },
  ],
  ["missing law entry", { markdown: markdown.replace("L6 and L7,", "L6,") }],
  ["malformed audit", { shelfAudit: "#print axioms Shelf.a\n#print axioms" }],
  ["empty audit", { shelfAudit: "import Shelf.Proofs" }],
  [
    "duplicate theorem",
    { capabilityAudit: "#print axioms A.name\n#print axioms A.name" },
  ],
  [
    "capability case without an expected answer",
    {
      vectorSuites: [
        verdict,
        { ...authority, json: JSON.stringify([{ id: "a", input: {} }]) },
      ],
    },
  ],
  ["malformed vectors", { vectorSuites: [{ ...authority, json: "{" }] }],
  ["missing capability suite", { vectorSuites: [authority, reads] }],
  ["empty corpus", { vectorSuites: [authority, { ...verdict, json: "[]" }] }],
  [
    "duplicate case",
    {
      vectorSuites: [
        verdict,
        { ...authority, json: JSON.stringify([vector, vector]) },
      ],
    },
  ],
  [
    "suite version that disagrees with its file name",
    {
      vectorSuites: [
        authority,
        verdict,
        { ...reads, json: JSON.stringify({ version: 1, cases: [vector] }) },
      ],
    },
  ],
  [
    "suite that no test runs",
    { vectorSuites: [authority, verdict, { ...reads, runner: null }] },
  ],
  [
    "protocol model missing from the ledger",
    { specifications: ["model.spock", "added.spock"] },
  ],
] as const) {
  it.effect(`refuses a report with a ${reason}`, () =>
    Effect.gen(function* rejectDrift() {
      const failure = yield* Effect.flip(
        buildEpistemicTelemetry({ ...sources, ...drift })
      );

      expect(failure.message).toMatch(/Invalid (?:SPEC.md|evidence)/u);
    })
  );
}
