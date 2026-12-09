// @effect-diagnostics nodeBuiltinImport:off -- This compiler seam test plants scratch sources and runs the installed effect-tsrs binary.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "@effect/vitest";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

const rules = [
  "effectFnOpportunity",
  "floatingEffect",
  "runEffectInsideEffect",
  "tryCatchInEffectGen",
] as const;

type Rule = (typeof rules)[number];

const plants: Record<Rule, string> = {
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

const failingRules = (output: string) =>
  new Set(
    [
      ...output.matchAll(
        /^(?<file>.+)\(\d+,\d+\): (?<severity>error|warning) TS\d+:.*effect\((?<rule>\w+)\)$/gmu
      ),
    ].flatMap(({ groups }) =>
      groups?.rule !== undefined &&
      path.basename(groups.file ?? "") === `${groups.rule}.ts`
        ? [groups.rule]
        : []
    )
  );

describe("Effect diagnostic fence canary", () => {
  it("fails the strict checker on every planted Effect bug through the base config", () => {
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
          files: rules.map((rule) => `${rule}.ts`),
        })
      );

      for (const rule of rules) {
        writeFileSync(path.join(directory, `${rule}.ts`), plants[rule]);
      }

      const result = spawnSync(
        path.join(repoRoot, "node_modules/.bin/effect-tsrs"),
        [
          "diagnostics",
          "--project",
          "tsconfig.json",
          "--strict",
          "--type-check",
        ],
        { cwd: directory, encoding: "utf-8" }
      );

      if (result.error !== undefined) {
        throw result.error;
      }

      const output = `${result.stdout}${result.stderr}`;

      expect(result.status, output).toBe(1);
      expect([...failingRules(output)].toSorted(), output).toEqual(rules);
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });
});
