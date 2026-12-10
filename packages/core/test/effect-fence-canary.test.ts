// @effect-diagnostics nodeBuiltinImport:off -- This compiler seam test plants scratch sources and runs the installed effect-tsrs binary.
import { spawnSync } from "node:child_process";
import {
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";

import {
  cleanPlant,
  errorPlants,
  missingSpanPlants,
  warningPlants,
} from "./fixtures/effect-fence-plants.js";
import { fenceMessage } from "./fixtures/fence-message.js";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

const packageRoot = path.resolve(import.meta.dirname, "..");

const plantsFile = "packages/core/test/fixtures/effect-fence-plants.ts";

const canaryFile = "packages/core/test/effect-fence-canary.test.ts";

const waivers: Readonly<Record<string, string>> = {};

const strictCheck =
  "effect-tsrs diagnostics --project tsconfig.json --strict --type-check";

const workspacesWithoutTypecheck = new Set(["packages/og"]);

const childSeverityWaivers = new Map([
  [
    "packages/motion/tsconfig.json",
    new Map([["extendsNativeError", ["src/easing.pure.ts"]]]),
  ],
]);

const ChildOptions = Schema.Struct({
  allowedExperimentalApis: Schema.optional(Schema.Array(Schema.String)),
  allowedUnstableApis: Schema.optional(Schema.Array(Schema.String)),
  diagnosticSeverity: Schema.optional(
    Schema.Record(Schema.String, Schema.Literal("off"))
  ),
});

const ChildPlugin = Schema.Struct({
  allowedExperimentalApis: Schema.optional(Schema.Array(Schema.String)),
  allowedUnstableApis: Schema.optional(Schema.Array(Schema.String)),
  name: Schema.Literal("@effect/language-service"),
  overrides: Schema.optional(
    Schema.Array(
      Schema.Struct({
        include: Schema.Array(Schema.String),
        options: ChildOptions,
      })
    )
  ),
});

const decodeChildPlugin = Schema.decodeUnknownSync(ChildPlugin, {
  onExcessProperty: "error",
});

const decodeChildConfig = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      compilerOptions: Schema.optional(
        Schema.Struct({
          plugins: Schema.optional(Schema.Array(Schema.Unknown)),
        })
      ),
      extends: Schema.String,
    })
  )
);

const decodeBaseConfig = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      compilerOptions: Schema.Struct({
        plugins: Schema.Array(
          Schema.Struct({
            diagnosticSeverity: Schema.Record(
              Schema.String,
              Schema.Literals([
                "error",
                "warning",
                "message",
                "suggestion",
                "off",
              ])
            ),
            effectFn: Schema.Array(Schema.String),
            ignoreEffectWarningsInTscExitCode: Schema.Boolean,
            name: Schema.Literal("@effect/language-service"),
          })
        ),
      }),
    })
  )
);

const decodeManifest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      scripts: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    })
  )
);

const read = (file: string) => readFileSync(path.join(repoRoot, file), "utf-8");

const workspaces = globSync(
  ["apps/*/package.json", "packages/*/package.json"],
  { cwd: repoRoot }
)
  .map((file) => path.dirname(file))
  .toSorted();

const baseSeverity = () => {
  const [plugin] = decodeBaseConfig(read("tsconfig.base.json")).compilerOptions
    .plugins;

  return plugin?.diagnosticSeverity ?? {};
};

const rulesAt = (
  severity: Readonly<Record<string, string>>,
  wanted: "error" | "warning"
) =>
  Object.entries(severity)
    .filter(([, level]) => level === wanted)
    .map(([rule]) => rule)
    .toSorted();

const errorRules = (severity: Readonly<Record<string, string>>) =>
  rulesAt(severity, "error");

const spanRules = new Set(["effectFnOpportunity"]);

const warningRules = (severity: Readonly<Record<string, string>>) =>
  rulesAt(severity, "warning").filter((rule) => !spanRules.has(rule));

const coverageGaps = (
  rules: readonly string[],
  plants: Readonly<Record<string, string>>,
  waived: Readonly<Record<string, string>>,
  level: "error" | "warning" = "error"
) => {
  const required = new Set(rules);
  const label = `${level[0]?.toUpperCase()}${level.slice(1)}-level`;

  return [
    ...rules.flatMap((rule) =>
      Object.hasOwn(plants, rule) || Object.hasOwn(waived, rule)
        ? []
        : [
            `${label} Effect rule \`${rule}\` has no canary plant. Without one, dropping or loosening the rule passes every gate unnoticed. Fix: add a plant named \`${rule}\` to \`${plantsFile}\`, or a reasoned waiver in \`${canaryFile}\`.`,
          ]
    ),
    ...rules.flatMap((rule) =>
      Object.hasOwn(plants, rule) && Object.hasOwn(waived, rule)
        ? [
            `Effect rule \`${rule}\` has both a plant and a waiver. A waived rule is one the canary cannot plant. Fix: delete the \`${rule}\` waiver in \`${canaryFile}\`.`,
          ]
        : []
    ),
    ...Object.keys(plants).flatMap((rule) =>
      required.has(rule)
        ? []
        : [
            `Canary plant \`${rule}\` targets a rule that is not ${level}-level in \`tsconfig.base.json\`. The rule was loosened, removed or renamed without owner sign-off. Fix: restore \`"${rule}": "${level}"\` in \`tsconfig.base.json\`, or delete the plant from \`${plantsFile}\` with owner sign-off.`,
          ]
    ),
    ...Object.keys(waived).flatMap((rule) =>
      required.has(rule)
        ? []
        : [
            `Canary waiver \`${rule}\` names a rule that is not ${level}-level in \`tsconfig.base.json\`. A stale waiver hides the next rule that takes its name. Fix: delete the \`${rule}\` waiver in \`${canaryFile}\`.`,
          ]
    ),
  ];
};

const diagnosticHeader =
  /^(?<file>\S.*?)\(\d+,\d+\): (?<severity>error|warning|message|suggestion) (?<code>TS\d+):/gmu;

const failuresByFile = (output: string) => {
  const headers = [...output.matchAll(diagnosticHeader)];
  const failures = new Map<string, string[]>();

  for (const [index, header] of headers.entries()) {
    const { code, file, severity } = header.groups ?? {};

    if (
      file === undefined ||
      (severity !== "error" && severity !== "warning")
    ) {
      continue;
    }

    const block = output.slice(
      header.index,
      headers[index + 1]?.index ?? output.length
    );

    const rule = /effect\((?<rule>\w+)\)/u.exec(block)?.groups?.rule ?? code;
    const name = path.basename(file, ".ts");

    failures.set(name, [...(failures.get(name) ?? []), `${severity}:${rule}`]);
  }

  return Object.fromEntries(failures);
};

const runStrict = (sources: Readonly<Record<string, string>>) => {
  mkdirSync(path.join(packageRoot, ".rat"), { recursive: true });

  const directory = mkdtempSync(
    path.join(packageRoot, ".rat/effect-fence-canary-")
  );

  try {
    writeFileSync(
      path.join(directory, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          plugins: [
            {
              allowedUnstableApis: ["@effect/vitest"],
              keyPatterns: ["service", "custom"].map((target) => ({
                pattern: "default",
                skipLeadingPath: [`${path.relative(packageRoot, directory)}/`],
                target,
              })),
              name: "@effect/language-service",
            },
          ],
        },
        extends: path.relative(
          directory,
          path.join(repoRoot, "tsconfig.base.json")
        ),
        files: Object.keys(sources).map((name) => `${name}.ts`),
      })
    );

    for (const [name, source] of Object.entries(sources)) {
      writeFileSync(path.join(directory, `${name}.ts`), source);
    }

    const result = spawnSync(
      path.join(repoRoot, "node_modules/.bin/effect-tsrs"),
      strictCheck.split(" ").slice(1),
      { cwd: directory, encoding: "utf-8" }
    );

    if (result.error !== undefined) {
      throw result.error;
    }

    const output = `${result.stdout}${result.stderr}`;

    return { failures: failuresByFile(output), output, status: result.status };
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

const checkChildConfig = (file: string, base: string) => {
  const config = decodeChildConfig(read(file));
  const plugins = config.compilerOptions?.plugins;

  expect(path.join(path.dirname(file), config.extends), file).toBe(base);

  if (plugins === undefined) {
    return;
  }

  expect(plugins.length, `${file} replaces the base plugins`).toBeGreaterThan(
    0
  );

  const waived = childSeverityWaivers.get(file) ?? new Map<string, string[]>();

  for (const plugin of plugins) {
    expect(() => decodeChildPlugin(plugin), file).not.toThrow();

    for (const override of decodeChildPlugin(plugin).overrides ?? []) {
      for (const rule of Object.keys(
        override.options.diagnosticSeverity ?? {}
      )) {
        expect(
          { include: override.include, rule },
          `${file} turns \`${rule}\` off without an exact waiver in \`${canaryFile}\``
        ).toEqual({ include: waived.get(rule) ?? [], rule });
      }
    }
  }
};

describe("Effect diagnostic fence canary", () => {
  it("has a plant or a reasoned waiver for every error-level rule in the base config", () => {
    const rules = errorRules(baseSeverity());

    expect(rules.length).toBeGreaterThan(0);
    expect(coverageGaps(rules, errorPlants, waivers)).toEqual([]);

    for (const reason of Object.values(waivers)) {
      expect(reason.trim().length).toBeGreaterThan(0);
    }
  });

  it("reports every coverage gap as a fence message", () => {
    const gaps = coverageGaps(
      ["planted", "twice", "unplanted"],
      { loosened: cleanPlant, planted: cleanPlant, twice: cleanPlant },
      { retired: "no longer exists", twice: "planted anyway" }
    );

    expect(gaps).toHaveLength(4);
    expect(gaps.map(fenceMessage)).not.toContain(undefined);
  });

  it("fails the strict checker on each planted rule with exactly that rule and passes the clean control", () => {
    const rules = errorRules(baseSeverity()).filter(
      (rule) => !Object.hasOwn(waivers, rule)
    );

    const plants = new Map(Object.entries(errorPlants));

    const { failures, output, status } = runStrict({
      clean: cleanPlant,
      ...Object.fromEntries(
        rules.flatMap((rule) => {
          const plant = plants.get(rule);

          return plant === undefined ? [] : [[rule, plant]];
        })
      ),
    });

    expect(status, output).toBe(1);
    expect(failures, output).toEqual(
      Object.fromEntries(rules.map((rule) => [rule, [`error:${rule}`]]))
    );
  });

  it("has a warning plant for every warning-level bug-hiding rule in the base config", () => {
    const rules = warningRules(baseSeverity());

    expect(rules.length).toBeGreaterThan(0);
    expect(coverageGaps(rules, warningPlants, {}, "warning")).toEqual([]);
  });

  it("fails the strict checker on each planted warning-level rule with exactly that warning", () => {
    const { failures, output, status } = runStrict({
      clean: cleanPlant,
      ...warningPlants,
    });

    expect(status, output).toBe(1);
    expect(failures, output).toEqual(
      Object.fromEntries(
        Object.keys(warningPlants).map((rule) => [rule, [`warning:${rule}`]])
      )
    );
  });

  it("fails the strict checker on missing-span warnings alone", () => {
    const { failures, output, status } = runStrict({
      clean: cleanPlant,
      ...missingSpanPlants,
    });

    expect(status, output).toBe(1);
    expect(failures, output).toEqual(
      Object.fromEntries(
        Object.keys(missingSpanPlants).map((plant) => [
          plant,
          ["warning:effectFnOpportunity"],
        ])
      )
    );
  });

  it("keeps warnings failing and both missing-span modes on in the base config", () => {
    const [plugin] = decodeBaseConfig(read("tsconfig.base.json"))
      .compilerOptions.plugins;

    expect(plugin?.ignoreEffectWarningsInTscExitCode).toBe(false);
    expect(plugin?.effectFn).toEqual(
      expect.arrayContaining(["inferred-span", "untraced"])
    );
  });

  it("runs every workspace through the strict checker on a config that inherits the base map", () => {
    expect(workspaces.length).toBeGreaterThan(0);
    expect(
      decodeManifest(read("package.json")).scripts?.["typecheck-scripts"]
    ).toBe(strictCheck);
    checkChildConfig("tsconfig.json", "tsconfig.base.json");

    for (const workspace of workspaces) {
      const typecheck = decodeManifest(read(`${workspace}/package.json`))
        .scripts?.typecheck;

      if (workspacesWithoutTypecheck.has(workspace)) {
        expect(typecheck, workspace).toBeUndefined();
        continue;
      }

      expect(typecheck, workspace).toContain(strictCheck);
      checkChildConfig(`${workspace}/tsconfig.json`, "tsconfig.base.json");
    }
  });
});
