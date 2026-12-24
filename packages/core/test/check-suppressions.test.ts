// @effect-diagnostics nodeBuiltinImport:off -- The seam test runs the real script against a throwaway Git repository.
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import {
  findSuppressions,
  renderSummary,
} from "../../../scripts/check-suppressions.ts";
import { fenceMessage } from "./fixtures/fence-message.ts";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

const script = path.join(repoRoot, "scripts/check-suppressions.ts");

const effectDirective = ["@effect", "diagnostics"].join("-");

const lintDirective = ["oxlint", "disable"].join("-");

const diffOf = (
  ...files: readonly {
    readonly added?: readonly (readonly [number, string])[];
    readonly file: string;
    readonly removed?: readonly (readonly [number, string])[];
  }[]
) =>
  files
    .flatMap(({ added = [], file, removed = [] }) => [
      `diff --git a/${file} b/${file}`,
      `--- a/${file}`,
      `+++ b/${file}`,
      `@@ -${removed[0]?.[0] ?? 0},${removed.length} +${added[0]?.[0] ?? 0},${added.length} @@`,
      ...removed.map(([, text]) => `-${text}`),
      ...added.map(([, text]) => `+${text}`),
    ])
    .join("\n");

const ruleNames = ["no-console", "no-debugger", "eqeqeq", "no-plusplus"];

const lintDisable = Arbitrary.all({
  rules: Arbitrary.array(Arbitrary.schema(Schema.Literals(ruleNames)), {
    maxLength: 4,
    minLength: 1,
  }),
  scope: Arbitrary.schema(Schema.Literals(["-next-line", "-line", ""])),
});

const lintLine = ({
  rules,
  scope,
}: {
  readonly rules: readonly string[];
  readonly scope: string;
}) =>
  `  // ${lintDirective}${scope} ${[...new Set(rules)].join(", ")} -- because`;

const scopeRank = (scope: string) => (scope === "" ? 1 : 0);

const sourceFile = Arbitrary.schema(
  Schema.Literals(["src/a.ts", "src/b.tsx", "apps/web/src/c.mjs"])
);

describe("check-suppressions directives", () => {
  it.prop(
    "a directive added to a source file is reported once, as added, at its line",
    [
      lintDisable,
      sourceFile,
      Arbitrary.schema(
        Schema.Int.check(Schema.isBetween({ maximum: 900, minimum: 1 }))
      ),
    ],
    ([disable, file, line]) => {
      const findings = findSuppressions(
        diffOf({ added: [[line, lintLine(disable)]], file })
      );

      expect(findings).toEqual([
        {
          directive: `${lintDirective}${disable.scope} ${[...new Set(disable.rules)].join(", ")}`,
          file,
          kind: "added",
          line,
          reason: "because",
        },
      ]);
    }
  );

  it.prop(
    "a directive moved within or across files is never reported",
    [lintDisable, sourceFile, sourceFile],
    ([disable, from, to]) => {
      const text = lintLine(disable);

      expect(
        findSuppressions(
          diffOf(
            { file: from, removed: [[10, text]] },
            { added: [[40, `    ${text.trim()}`]], file: to }
          )
        )
      ).toEqual([]);
    }
  );

  it.prop(
    "an edited directive is reported only when its scope or rule set grows",
    [lintDisable, lintDisable],
    ([before, after]) => {
      const beforeRules = new Set(before.rules);

      const grows =
        scopeRank(after.scope) > scopeRank(before.scope) ||
        after.rules.some((rule) => !beforeRules.has(rule));

      const findings = findSuppressions(
        diffOf({
          added: [[5, lintLine(after)]],
          file: "src/edit.ts",
          removed: [[5, lintLine(before)]],
        })
      );

      expect(findings.map((finding) => finding.kind)).toEqual(
        grows ? ["broadened"] : []
      );
    }
  );

  it("reports a next-line disable that becomes a file-level disable", () => {
    const findings = findSuppressions(
      diffOf({
        added: [[1, `/* ${lintDirective} no-console -- whole fixture */`]],
        file: "src/a.ts",
        removed: [[1, `// ${lintDirective}-next-line no-console -- one call`]],
      })
    );

    expect(findings).toMatchObject([
      { kind: "broadened", reason: "whole fixture" },
    ]);
  });

  it("reports Effect overrides that stop failing and ignores ones that tighten", () => {
    const findings = findSuppressions(
      diffOf({
        added: [
          [1, `// ${effectDirective} nodeBuiltinImport:off -- seam test`],
          [2, `// ${effectDirective}-next-line globalDate:error -- stricter`],
          [3, `// ${effectDirective}-next-line globalDate:warning`],
          [4, "// @ts-expect-error -- the fixture is wrong on purpose"],
          [5, "// @ts-nocheck"],
        ],
        file: "src/a.ts",
      })
    );

    expect(
      findings.map(({ directive, line, reason }) => ({
        directive,
        line,
        reason,
      }))
    ).toEqual([
      {
        directive: `${effectDirective} nodeBuiltinImport:off`,
        line: 1,
        reason: "seam test",
      },
      {
        directive: "@ts-expect-error",
        line: 4,
        reason: "the fixture is wrong on purpose",
      },
      { directive: "@ts-nocheck", line: 5, reason: "" },
    ]);
  });

  it("reports @ts-expect-error turning into @ts-ignore", () => {
    expect(
      findSuppressions(
        diffOf({
          added: [[3, "  // @ts-ignore -- why"]],
          file: "src/a.ts",
          removed: [[3, "  // @ts-expect-error -- why"]],
        })
      )
    ).toMatchObject([{ directive: "@ts-ignore", kind: "broadened" }]);
  });

  it("ignores directives quoted in strings and in prose files", () => {
    expect(
      findSuppressions(
        diffOf(
          {
            added: [
              [
                1,
                `const fixture = "// ${lintDirective}-next-line no-debugger";`,
              ],
              [2, `const url = "https://example.test"; // plain words`],
            ],
            file: "src/a.ts",
          },
          {
            added: [[1, `Write \`// ${lintDirective} no-console -- why\`.`]],
            file: "docs/guide.md",
          }
        )
      )
    ).toEqual([]);
  });
});

describe("check-suppressions config", () => {
  it("reports lowered, new-off and dropped oxlint rules, not moved ones", () => {
    const findings = findSuppressions(
      diffOf({
        added: [
          [10, `    "no-console": "warn",`],
          [11, `    "eqeqeq": "error",`],
          [12, `        "no-plusplus": "off",`],
          [13, `    "no-alert": "error",`],
        ],
        file: "oxlint.config.ts",
        removed: [
          [10, `    "no-console": "error",`],
          [11, `    "no-debugger": "error",`],
          [40, `    "eqeqeq": "error",`],
        ],
      })
    );

    expect(
      findings.map(({ directive, kind }) => ({ directive, kind }))
    ).toEqual([
      { directive: "no-console: error → warn", kind: "broadened" },
      { directive: "no-debugger: error → removed", kind: "broadened" },
      { directive: "no-plusplus: off", kind: "added" },
    ]);
  });

  it("reports loosened tsconfig diagnostics and compiler flags", () => {
    const findings = findSuppressions(
      diffOf({
        added: [
          [5, `    "noUncheckedIndexedAccess": false,`],
          [6, `        "ignoreEffectWarningsInTscExitCode": true,`],
          [7, `          "floatingEffect": "warning",`],
          [8, `          "globalDate": "suggestion",`],
          [9, `          "missingEffectError": "error",`],
          [10, `    "noEmit": false,`],
        ],
        file: "tsconfig.base.json",
        removed: [
          [5, `    "noUncheckedIndexedAccess": true,`],
          [6, `        "ignoreEffectWarningsInTscExitCode": false,`],
          [7, `          "floatingEffect": "error",`],
        ],
      })
    );

    expect(findings.map(({ directive }) => directive)).toEqual([
      "noUncheckedIndexedAccess: true → false",
      "ignoreEffectWarningsInTscExitCode: false → true",
      "floatingEffect: error → warning",
      "globalDate: suggestion",
    ]);
  });

  it("reports new ignore patterns and Effect API allowances by their enclosing list", () => {
    const oxlint = [
      "export default {",
      "  ignorePatterns: [",
      '    "**/dist/**",',
      '    "src/{a,b}/**",',
      "  ],",
      '  plugins: ["src/plugin.ts"],',
      "};",
    ].join("\n");

    const tsconfig = [
      "{",
      '  "plugins": [',
      "    {",
      '      "allowedUnstableApis": [',
      '        "effect/FileSystem",',
      '        "effect/Path"',
      "      ],",
      '      "allowedExperimentalApis": [',
      '        "effect/ui/html/Html#component"',
      "      ]",
      "    }",
      "  ]",
      "}",
    ].join("\n");

    const findings = findSuppressions(
      diffOf(
        {
          added: [
            [4, `    "src/{a,b}/**",`],
            [6, `  plugins: ["src/plugin.ts"],`],
          ],
          file: "oxlint.config.ts",
        },
        {
          added: [
            [6, `        "effect/Path"`],
            [7, "      ],"],
            [8, '      "allowedExperimentalApis": ['],
            [9, `        "effect/ui/html/Html#component"`],
          ],
          file: "packages/x/tsconfig.json",
        }
      ),
      new Map([
        ["oxlint.config.ts", oxlint],
        ["packages/x/tsconfig.json", tsconfig],
      ])
    );

    expect(
      findings.map(({ directive, file }) => ({ directive, file }))
    ).toEqual([
      {
        directive: 'ignorePatterns += "src/{a,b}/**"',
        file: "oxlint.config.ts",
      },
      {
        directive: 'allowedUnstableApis += "effect/Path"',
        file: "packages/x/tsconfig.json",
      },
      {
        directive: 'allowedExperimentalApis += "effect/ui/html/Html#component"',
        file: "packages/x/tsconfig.json",
      },
    ]);
  });
});

describe("check-suppressions summary", () => {
  it("escapes table cells so a pipe in a reason cannot split a row", () => {
    const summary = renderSummary(
      [
        {
          directive: `${lintDirective}-next-line a`,
          file: "src/a.ts",
          kind: "added",
          line: 3,
          reason: "x | y",
        },
      ],
      "main"
    );

    const row = summary.split("\n").find((line) => line.includes("src/a.ts"));

    expect(row?.split(/(?<!\\)\|/u)).toHaveLength(7);
  });

  it("reports to the job summary and exits 0, even when the base is missing", () => {
    const cwd = mkdtempSync(path.join(tmpdir(), "check-suppressions-"));

    const summary = path.join(cwd, "summary.md");

    const git = (...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=Test", "-c", "user.email=test@example.test", ...args],
        { cwd, encoding: "utf-8" }
      ).trim();

    const run = (base: string) => {
      rmSync(summary, { force: true });

      const child = spawnSync(process.execPath, [script, "--base", base], {
        cwd,
        encoding: "utf-8",
        env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
      });

      return { child, summary: readFileSync(summary, "utf-8") };
    };

    try {
      git("init", "--quiet");
      mkdirSync(path.join(cwd, "src"));
      writeFileSync(path.join(cwd, "src/a.ts"), "export {};\n");
      git("add", ".");
      git("commit", "--quiet", "-m", "base");
      const base = git("rev-parse", "HEAD");
      writeFileSync(
        path.join(cwd, "src/a.ts"),
        `// ${lintDirective}-next-line no-console -- seam\nexport {};\n`
      );
      git("commit", "--quiet", "-am", "head");

      const found = run(base);

      expect(found.child.status).toBe(0);
      expect(found.summary).toContain("| `src/a.ts` | 1 |");

      const missing = run("not-a-ref");

      expect(missing.child.status).toBe(0);
      expect(
        fenceMessage(missing.summary.trim().split("\n").at(-1) ?? "")
      ).toBeDefined();
    } finally {
      rmSync(cwd, { force: true, recursive: true });
    }
  });
});
