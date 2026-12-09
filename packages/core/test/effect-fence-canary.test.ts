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

const repoRoot = path.resolve(import.meta.dirname, "../../..");

const strictCheck =
  "effect-tsrs diagnostics --project tsconfig.json --strict --type-check";

const rules = [
  "effectFnOpportunity",
  "floatingEffect",
  "runEffectInsideEffect",
  "tryCatchInEffectGen",
] as const;

type Rule = (typeof rules)[number];

const plants: Record<Rule | "clean", string> = {
  clean: `import { Effect } from "effect";

export const settled = Effect.fn("Canary.settled")(function* (amount: number) {
  const doubled = yield* Effect.succeed(amount * 2);

  return doubled + 1;
});
`,
  effectFnOpportunity: `import { Effect } from "effect";

export const opportunity = (amount: number) =>
  Effect.gen(function* () {
    const doubled = yield* Effect.succeed(amount * 2);
    return doubled + 1;
  });
`,
  floatingEffect: `import { Effect } from "effect";

export const write = Effect.fn("Canary.write")(function* (
  update: Effect.Effect<void>
) {
  update;
  yield* Effect.void;
});
`,
  runEffectInsideEffect: `import { Effect } from "effect";

export const nested = Effect.fn("Canary.nested")(function* () {
  yield* Effect.void;
  return Effect.runSync(Effect.succeed(1));
});
`,
  tryCatchInEffectGen: `import { Effect } from "effect";

export const parse = Effect.fn("Canary.parse")(function* (text: string) {
  yield* Effect.void;
  try {
    return BigInt(text);
  } catch {
    return 0n;
  }
});
`,
};

const warningRules = ["inferredSpan", "untracedMethod"] as const;

type WarningRule = (typeof warningRules)[number];

const warningPlants: Record<WarningRule, string> = {
  inferredSpan: `import { Context, Effect, Layer } from "effect";

class Ledger extends Context.Service<
  Ledger,
  { readonly total: (amount: number) => Effect.Effect<number> }
>()("Canary/Ledger") {}

export const layer = Layer.effect(
  Ledger,
  Effect.gen(function* makeLedger() {
    yield* Effect.void;

    return { total: (amount: number) => Effect.succeed(amount * 2) };
  })
);
`,
  untracedMethod: `import { Effect } from "effect";

export const helpers = {
  doubled: (amount: number) =>
    Effect.gen(function* () {
      const doubled = yield* Effect.succeed(amount * 2);
      return doubled + 1;
    }),
};
`,
};

const workspacesWithoutTypecheck = new Set(["packages/og"]);

const ChildOptions = Schema.Struct({
  allowedExperimentalApis: Schema.optional(Schema.Array(Schema.String)),
  allowedUnstableApis: Schema.optional(Schema.Array(Schema.String)),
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

const failuresByFile = (output: string) => {
  const failures = new Map<string, string[]>();

  for (const { groups } of output.matchAll(
    /^(?<file>.+)\(\d+,\d+\): (?:error|warning) (?<code>TS\d+):(?<message>.*)$/gmu
  )) {
    if (groups?.file === undefined) {
      continue;
    }

    const rule = /effect\((?<rule>\w+)\)$/u.exec(groups.message ?? "")?.groups
      ?.rule;

    const file = path.basename(groups.file, ".ts");

    failures.set(file, [
      ...(failures.get(file) ?? []),
      rule ?? groups.code ?? "",
    ]);
  }

  return Object.fromEntries(failures);
};

const runStrict = (sources: Readonly<Record<string, string>>) => {
  mkdirSync(path.join(repoRoot, ".rat"), { recursive: true });

  const directory = mkdtempSync(
    path.join(repoRoot, ".rat/effect-fence-canary-")
  );

  try {
    writeFileSync(
      path.join(directory, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { types: [] },
        extends: "../../tsconfig.base.json",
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

  for (const plugin of plugins) {
    expect(() => decodeChildPlugin(plugin), file).not.toThrow();
  }
};

describe("Effect diagnostic fence canary", () => {
  it("fails the strict checker on every planted Effect bug and passes the clean control", () => {
    const { failures, output, status } = runStrict(plants);

    expect(status, output).toBe(1);
    expect(failures, output).toEqual(
      Object.fromEntries(rules.map((rule) => [rule, [rule]]))
    );
  });

  it("fails the strict checker on missing-span warnings alone", () => {
    const { failures, output, status } = runStrict({
      clean: plants.clean,
      ...warningPlants,
    });

    expect(status, output).toBe(1);
    expect(failures, output).toEqual(
      Object.fromEntries(
        warningRules.map((rule) => [rule, ["effectFnOpportunity"]])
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
