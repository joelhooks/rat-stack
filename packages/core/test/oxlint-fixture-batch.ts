// @effect-diagnostics nodeBuiltinImport:off -- This harness writes temporary fixtures and invokes the real oxlint CLI.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Schema } from "effect";
import { beforeAll, expect, it } from "vitest";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

const oxlint = path.join(repoRoot, "node_modules/.bin/oxlint");

const DiagnosticSchema = Schema.Struct({
  code: Schema.String,
  filename: Schema.String,
  message: Schema.String,
  severity: Schema.String,
});

type Diagnostic = typeof DiagnosticSchema.Type;

const decodeReport = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      diagnostics: Schema.Array(DiagnosticSchema),
      number_of_files: Schema.Int,
    })
  )
);

interface LintFixtureConfig {
  readonly name: string;
  readonly plugin: string;
  readonly fixtureFolder: string;
  readonly rules: Readonly<Record<string, string>>;
}

interface Fixture {
  readonly area: string;
  readonly source: string;
}

interface FixtureChecks {
  readonly passes: () => void;
  readonly rejects: (message: string) => void;
  readonly excludes: (code: string) => void;
}

type DefineFixtures = (
  fixture: (area: string, source: string, label?: string) => FixtureChecks
) => void;

const lintFixtures = (
  { name, plugin, fixtureFolder, rules }: LintFixtureConfig,
  fixtures: readonly Fixture[]
) => {
  const directory = mkdtempSync(path.join(tmpdir(), `${name}-`));

  try {
    const config = path.join(directory, "oxlint.json");
    writeFileSync(
      config,
      JSON.stringify({
        jsPlugins: [{ name, specifier: plugin }],
        rules,
      })
    );

    const files = fixtures.map(({ area, source }, index) => {
      const parent = path.join(directory, area, fixtureFolder);
      const file = path.join(parent, `fixture-${index}.ts`);
      mkdirSync(parent, { recursive: true });
      writeFileSync(file, source);

      return file;
    });

    const result = spawnSync(
      oxlint,
      ["-c", config, "--no-ignore", "--format", "json", ...files],
      { cwd: repoRoot, encoding: "utf-8" }
    );

    if (
      result.error ||
      (result.status !== 0 && result.status !== 1) ||
      !result.stdout
    ) {
      throw new Error(
        `Oxlint fixture batch ${name} did not complete (status ${result.status}, signal ${result.signal}). ${result.stderr}`,
        { cause: result.error }
      );
    }

    const report = decodeReport(result.stdout);
    expect(report.number_of_files, `fixtures linted by ${name}`).toBe(
      files.length
    );
    expect(result.status, `oxlint exit status for ${name}`).toBe(
      report.diagnostics.some(({ severity }) => severity === "error") ? 1 : 0
    );

    const diagnosticsByFile = new Map<string, Diagnostic[]>(
      files.map((file) => [file, []])
    );

    for (const diagnostic of report.diagnostics) {
      const diagnostics = diagnosticsByFile.get(
        path.resolve(repoRoot, diagnostic.filename)
      );

      if (!diagnostics) {
        throw new Error(
          `Oxlint returned a diagnostic for an unknown fixture: ${diagnostic.filename}`
        );
      }

      diagnostics.push(diagnostic);
    }

    return [...diagnosticsByFile.values()];
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

export const lintFixtureTests = (config: LintFixtureConfig) => {
  const fixtures: Fixture[] = [];
  const results: (readonly Diagnostic[])[] = [];

  beforeAll(() => {
    results.push(...lintFixtures(config, fixtures));
  });

  return (name: string, define: DefineFixtures) => {
    const checks: (() => void)[] = [];
    define((area, source, filename) => {
      const index = fixtures.push({ area, source }) - 1;
      const label = `${area}/${filename ?? `fixture-${index}.ts`}\n${source}`;

      const inspect = (check: (diagnostics: readonly Diagnostic[]) => void) => {
        checks.push(() => {
          const diagnostics = results[index];

          if (!diagnostics) {
            throw new Error(`Missing lint result for ${label}`);
          }

          check(diagnostics);
        });
      };

      return {
        passes: () => {
          inspect((diagnostics) => {
            expect
              .soft(
                diagnostics.filter(({ severity }) => severity === "error"),
                label
              )
              .toEqual([]);
          });
        },
        rejects: (message) => {
          inspect((diagnostics) => {
            expect
              .soft(
                diagnostics
                  .filter(({ severity }) => severity === "error")
                  .map((item) => item.message),
                label
              )
              .toEqual(
                expect.arrayContaining([expect.stringContaining(message)])
              );
          });
        },
        excludes: (code) => {
          inspect((diagnostics) => {
            expect
              .soft(
                diagnostics.map((item) => item.code),
                label
              )
              .not.toContain(code);
          });
        },
      };
    });

    it(name, () => {
      expect(checks.length, "registered fixture assertions").toBeGreaterThan(0);

      for (const check of checks) {
        check();
      }
    });
  };
};
