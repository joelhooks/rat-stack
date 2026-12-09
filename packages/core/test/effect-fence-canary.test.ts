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
  {
    cwd: repoRoot,
  }
)
  .map((file) => path.dirname(file))
  .filter(
    (workspace) =>
      decodeManifest(read(`${workspace}/package.json`)).scripts?.typecheck !==
      undefined
  )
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

describe("Effect diagnostic fence canary", () => {
  it("fails the strict checker on every planted Effect bug and passes the clean control", () => {
    mkdirSync(path.join(repoRoot, ".rat"), { recursive: true });

    const directory = mkdtempSync(
      path.join(repoRoot, ".rat/effect-fence-canary-")
    );

    const names = ["clean", ...rules] as const;

    try {
      writeFileSync(
        path.join(directory, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: { types: [] },
          extends: "../../tsconfig.base.json",
          files: names.map((name) => `${name}.ts`),
        })
      );

      for (const name of names) {
        writeFileSync(path.join(directory, `${name}.ts`), plants[name]);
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

      expect(result.status, output).toBe(1);
      expect(failuresByFile(output), output).toEqual(
        Object.fromEntries(rules.map((rule) => [rule, [rule]]))
      );
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it("keeps warnings failing and inferred spans on in the base config", () => {
    const [plugin] = decodeBaseConfig(read("tsconfig.base.json"))
      .compilerOptions.plugins;

    expect(plugin?.ignoreEffectWarningsInTscExitCode).toBe(false);
    expect(plugin?.effectFn).toContain("inferred-span");
  });

  it("runs every workspace through the strict checker on a config that inherits the base map", () => {
    expect(workspaces.length).toBeGreaterThan(0);
    expect(
      decodeManifest(read("package.json")).scripts?.["typecheck-scripts"]
    ).toBe(strictCheck);

    for (const workspace of workspaces) {
      expect(
        decodeManifest(read(`${workspace}/package.json`)).scripts?.typecheck,
        workspace
      ).toContain(strictCheck);

      const config = decodeChildConfig(read(`${workspace}/tsconfig.json`));

      for (const plugin of config.compilerOptions?.plugins ?? []) {
        expect(() => decodeChildPlugin(plugin), workspace).not.toThrow();
      }

      expect(path.join(workspace, config.extends), workspace).toBe(
        "tsconfig.base.json"
      );
    }

    expect(decodeChildConfig(read("tsconfig.json")).extends).toBe(
      "./tsconfig.base.json"
    );
  });
});
