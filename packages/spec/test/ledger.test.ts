import { expect, it } from "@effect/vitest";

import { verifySpecLedger } from "../src/index.js";

const leaf = "skills/rat-stack-mode/principles/verify.md";

const sources = {
  files: new Set([leaf, "docs", "docs/check.md", "spec/Policy.spock"]),
  specifications: ["spec/Policy.spock"],
  principles: [leaf],
  rules: new Set([
    "no-shortcuts",
    "floatingEffect",
    "xstate-effect/no-inline-effect",
  ]),
};

const clean = [
  "## 1. Structure of the specification",
  "- `lint-fenced` means a static rule checks a pattern.",
  "- `review-only` means a reviewer inspected the result.",
  "[Guide](./docs/check.md#scope) [More](https://example.org) [Here](#scope)",
  "## 2. Portable core principles",
  `[Verify](./${leaf}#example)`,
  "## 3. Conditional conformance laws",
  "### L1. Enforce policy",
  "### L2. Agree across surfaces",
  "## 4. Spec-to-fence traceability map",
  "Use the `rat-stack-patterns` prefix. [`@rat-stack/core`](docs)",
  "- `no-shortcuts`, `floatingEffect` and `xstate-effect/no-inline-effect`.",
  "## 5. Reference implementation conformance ledger",
  "### L1 and L2. Policy",
  "- **L1 and L2, `lint-fenced` for imports, `review-only` for calls.** See `CheckPolicy` in [the model](spec/Policy.spock).",
  "- **L1, [example](docs/check.md).** **`review-only`** for other inputs.",
].join("\n");

it("counts relative links, distinct rules, leaves and laws in a complete ledger", () => {
  expect(verifySpecLedger(clean, sources)).toEqual({
    failures: [],
    laws: 2,
    links: 5,
    principles: 1,
    rules: 3,
    specifications: 1,
  });
});

it("rejects a missing file even when the reference includes an anchor", () => {
  const broken = clean.replace("check.md#scope", "missing.md#scope");
  expect(verifySpecLedger(broken, sources).failures).toEqual([
    { kind: "missing-file", subject: "docs/missing.md" },
  ]);
});

it("does not let a link outside the principles section cover a leaf", () => {
  const moved = clean.replace(`[Verify](./${leaf}#example)`, "");
  expect(
    verifySpecLedger(`${moved}\n[Verify](${leaf})`, sources).failures
  ).toEqual([{ kind: "unlinked-principle", subject: leaf }]);
});

it("reports both sides of a stale principle link", () => {
  const stale = clean.replace("verify.md", "retired.md");
  expect(verifySpecLedger(stale, sources).failures).toEqual([
    {
      kind: "missing-file",
      subject: "skills/rat-stack-mode/principles/retired.md",
    },
    { kind: "unlinked-principle", subject: leaf },
  ]);
});

it("refuses a protocol model that the evidence section never cites", () => {
  const cited = "[the model](spec/Policy.spock)";
  const elsewhere = clean.replace(cited, "the model");

  expect(
    verifySpecLedger(elsewhere.replace("## 5.", `- ${cited}\n## 5.`), sources)
      .failures
  ).toEqual([
    { kind: "unregistered-specification", subject: "spec/Policy.spock" },
  ]);
});

it("requires an entry for each law even when a group heading still names it", () => {
  const gap = clean.replace("**L1 and L2,", "**L1,");
  expect(verifySpecLedger(gap, sources).failures).toEqual([
    { kind: "uncovered-law", subject: "L2" },
  ]);
});

it("identifies invented lint rules and diagnostics together", () => {
  const drift = clean
    .replace("no-shortcuts", "no-phantom")
    .replace("floatingEffect", "inventedDiagnostic");

  expect(verifySpecLedger(drift, sources).failures).toEqual([
    { kind: "unknown-rule", subject: "no-phantom" },
    { kind: "unknown-rule", subject: "inventedDiagnostic" },
  ]);
});

it("checks even the second evidence label in a ledger header against section 1", () => {
  const drift = clean.replace("`review-only` for calls", "`assumed` for calls");
  expect(verifySpecLedger(drift, sources).failures).toEqual([
    { kind: "unknown-evidence-label", subject: "assumed" },
  ]);
});

it("refuses an absent traceability section instead of accepting zero rule checks", () => {
  const missing = clean.replace("## 4.", "## 6.");
  expect(verifySpecLedger(missing, sources).failures).toEqual([
    { kind: "missing-section", subject: "4" },
  ]);
});
