// @effect-diagnostics nodeBuiltinImport:off -- These seam tests build throwaway Git checkouts and spawn the audit CLI against them.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

const script = path.join(repoRoot, "scripts/effect-style-audit.ts");

const header = 'import { Schema } from "effect";\n\n';

const messageOnly = (name: string) =>
  `export class ${name} extends Schema.TaggedError<${name}>()("${name}", {\n  message: Schema.String,\n}) {}\n`;

const fixture = {
  "skills/effect-style/SKILL.md": "# Effect style\n",
  "skills/effect-style/rules/one-tagged-error-per-reason.md": "# Rule\n",
  "oxlint.config.ts":
    'export default { rules: { "rat-stack-patterns/tagged-error-no-message-only": "error" } };\n',
  "apps/web/src/violation.ts": header + messageOnly("Loose"),
  "packages/auth/src/opaque.ts": `${header}export class Opaque extends Schema.TaggedError<Opaque>()("Opaque", {\n  // oxlint-disable-next-line rat-stack-patterns/tagged-error-no-message-only, no-console -- one opaque tag on purpose\n  message: Schema.String,\n}) {}\n`,
  "packages/auth/src/unreasoned.ts": `${header}export class Hush extends Schema.TaggedError<Hush>()("Hush", {\n  // oxlint-disable-next-line rat-stack-patterns/tagged-error-no-message-only\n  message: Schema.String,\n}) {}\n`,
  "packages/core/src/stale.ts": `${header}// oxlint-disable-next-line rat-stack-patterns/tagged-error-no-message-only -- left behind\nexport class Typed extends Schema.TaggedError<Typed>()("Typed", { id: Schema.String }) {}\n`,
  "packages/core/src/stored.ts": `${header}export class Stored extends Schema.TaggedError<Stored>()("Stored", {\n  id: Schema.String,\n  message: Schema.String,\n}) {}\n`,
  "packages/core/src/comments.ts": `${header}export class Commented extends Schema.TaggedError<Commented>()("Commented", {
  id: Schema.String, // don't consume the next field
  /* ) } */ message: Schema.String,
}) {}`,
  "packages/core/src/nested.ts": `${header}export class Nested extends Schema.TaggedError<Nested>()("Nested", {
  message: Schema.String, detail: Schema.Struct({ message: Schema.Literal("detail") })
}) {}
export class Inner extends Schema.TaggedError<Inner>()("Inner", {
  detail: Schema.Struct({ message: Schema.String })
}) {}`,
  "packages/core/src/unused.ts": `${header}// oxlint-disable-next-line rat-stack-patterns/tagged-error-no-message-only -- stale
export class Unused extends Schema.TaggedError<Unused>()("Unused", { id: Schema.String, message: Schema.String }) {}`,
  "packages/core/src/variants.ts": `${header}export class Plain extends Data.TaggedError("Plain")<{ readonly message: string }> {}
export class Other extends Schema.TaggedErrorClass<Other>()("Other", { message: Schema.String }) {}
export const Alias = class extends Data.TaggedError("Alias")<{ readonly message: string }> {};
export const text = "TaggedError // oxlint-disable-next-line rat-stack-patterns/tagged-error-no-message-only -- example";`,
  "packages/core/src/fixed.ts": `${header}export class Fixed extends Schema.TaggedError<Fixed>()("Fixed", {\n  message: Schema.Literal("Gone."),\n}) {}\n`,
  "scripts/outside.ts": header + messageOnly("Outside"),
  "packages/core/test/outside.ts": header + messageOnly("InTests"),
};

const untracked = {
  "apps/web/src/untracked.ts": header + messageOnly("Untracked"),
};

const write = (root: string, files: Readonly<Record<string, string>>) => {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
};

const checkout = (root: string, files: Readonly<Record<string, string>>) => {
  write(root, files);

  const git = (...args: string[]) =>
    spawnSync("git", ["-C", root, ...args], { encoding: "utf-8" });

  git("-c", "init.defaultBranch=main", "init", "-q");
  git("add", "--", ...Object.keys(files));
};

const run = (...args: string[]) =>
  spawnSync(process.execPath, [script, ...args], {
    cwd: repoRoot,
    encoding: "utf-8",
  });

describe("effect-style audit", () => {
  const scratch = mkdtempSync(path.join(tmpdir(), "effect-style-audit-test-"));
  const repo = path.join(scratch, "packages", "downstream");
  const bare = path.join(scratch, "bare");
  const plain = path.join(scratch, "plain");

  beforeAll(() => {
    mkdirSync(bare);
    checkout(plain, {
      "apps/web/src/main.ts": 'export const tool = "send_feedback";',
      "skills/effect-style/SKILL.md": "# Effect style",
    });
    checkout(repo, fixture);
    write(repo, untracked);
  });

  afterAll(() => {
    rmSync(scratch, { force: true, recursive: true });
  });

  it("reports adoption when no runtime source uses tagged errors", () => {
    const result = run("--json", plain);

    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      repo: plain,
      skill: "skills/effect-style/SKILL.md",
      sendFeedback: "apps/web/src/main.ts",
      runtimeFiles: 1,
      taggedErrorFiles: 0,
      findings: [],
    });
  });

  it("dry runs the real rule on tracked runtime files and separates leads from violations", () => {
    const result = run("--json", plain, repo);
    const [first, line] = result.stdout.trim().split("\n");
    const audit: unknown = JSON.parse(line ?? "null");

    expect(result.status, result.stderr).toBe(1);
    expect(JSON.parse(first ?? "null")).toMatchObject({
      repo: plain,
      findings: [],
    });
    expect(audit).toMatchObject({
      repo,
      skill: "skills/effect-style/SKILL.md",
      lintConfig: "oxlint.config.ts",
      oneTaggedErrorPerReason: {
        doc: "skills/effect-style/rules/one-tagged-error-per-reason.md",
        lint: "error",
      },
      matchEveryVariant: { doc: null, lint: null },
      sendFeedback: null,
      revision: null,
      modified: true,
      missingRules: [
        "name-each-step-with-gen",
        "option-inside-null-at-the-edge",
        "match-every-variant",
        "phases-are-variants-not-flags",
      ],
      runtimeFiles: 10,
      taggedErrorFiles: 10,
      findings: [
        { kind: "candidate", file: "packages/core/src/comments.ts", line: 3 },
        { kind: "candidate", file: "packages/core/src/nested.ts", line: 3 },
        { kind: "candidate", file: "packages/core/src/stored.ts", line: 3 },
        { kind: "candidate", file: "packages/core/src/unused.ts", line: 4 },
        { kind: "candidate", file: "packages/core/src/variants.ts", line: 3 },
        { kind: "candidate", file: "packages/core/src/variants.ts", line: 4 },
        { kind: "candidate", file: "packages/core/src/variants.ts", line: 5 },
        { kind: "exception", file: "packages/auth/src/opaque.ts", line: 4 },
        { kind: "stale", file: "packages/core/src/stale.ts", line: 3 },
        { kind: "stale", file: "packages/core/src/unused.ts", line: 3 },
        {
          kind: "unreasoned",
          file: "packages/auth/src/unreasoned.ts",
          line: 4,
        },
        { kind: "violation", file: "apps/web/src/violation.ts", line: 4 },
      ],
    });
  });

  it("prints relative paths with one fix per finding kind", () => {
    const result = run(repo);

    expect(result.stdout).toContain(
      "  violation  apps/web/src/violation.ts:4:3"
    );
    expect(result.stdout).toContain(
      "gap  rule       match-every-variant: doc missing"
    );
    expect(result.stdout).toMatch(/fix violation: .+`get message\(\)`/u);
  });

  it("reports an incomplete audit when oxlint cannot parse a tracked file", () => {
    const file = "apps/web/src/violation.ts";
    write(repo, { [file]: "class Broken extends Schema.TaggedError<" });

    try {
      const result = run("--json", repo);
      expect(result.status).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(file);
    } finally {
      write(repo, { [file]: fixture[file] });
    }
  });

  it("refuses a folder that is not a Git checkout", () => {
    const result = run(bare);

    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(
      /is not a readable Git work tree\. .+\. Fix: /u
    );
  });
});
