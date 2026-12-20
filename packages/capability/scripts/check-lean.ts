import assert from "node:assert/strict";
import { homedir } from "node:os";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Config, Effect, FileSystem, Option, Path } from "effect";
import { ChildProcess } from "effect/process";

import { runChild } from "./run-child.ts";

const version = "4.37.0";

const formal = `${import.meta.dirname}/../formal`;

const discover = Effect.fnUntraced(function* discover(name: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const windows = process.platform === "win32";
  const search = yield* Config.String("PATH").pipe(Config.withDefault(""));

  const directories = [
    ...search.split(windows ? ";" : ":"),
    path.join(homedir(), ".local", `lean-${version}`, "bin"),
  ];

  for (const directory of directories) {
    const candidate = path.resolve(directory, windows ? `${name}.exe` : name);

    const found = yield* fs.lstat(candidate).pipe(
      Effect.as(true),
      Effect.catchReason("PlatformError", "NotFound", () =>
        Effect.succeed(false)
      )
    );

    if (found) {
      return Option.some(candidate);
    }
  }

  return Option.none<string>();
});

const theorems = [
  "Authority.unknown_lookup_fails_closed",
  "Authority.revoked_or_missing_denies",
  "Authority.invocation_cannot_mutate_policy",
  "Authority.surface_equivalence",
  "Authority.denial_dominates",
  "Verdict.unknown_never_allows",
  "Verdict.fail_never_allows",
  "Verdict.combine_unknown_never_passes",
  "Verdict.combine_fail_absorbs",
  "Verdict.combine_comm",
  "Verdict.combine_assoc",
  "Verdict.combine_idem",
  "Verdict.refine_monotone",
  "Verdict.gate_requires_evidence",
  "Verdict.retired_left_id",
  "Verdict.retired_right_id",
  "Verdict.retired_never_allows",
  "Verdict.all_retired_never_allows",
  "Verdict.retired_cannot_clear_fail",
  "Verdict.retired_cannot_clear_unknown",
];

const allowed = new Set(["propext", "Classical.choice", "Quot.sound"]);

const auditLine =
  /^'(?<theorem>[\w.]+)' (?:does not depend on any axioms|depends on axioms: \[(?<axioms>[\w.]+(?:, [\w.]+)*)?\])$/u;

const audit = (output: string, names: readonly string[]) => {
  const missing = new Set(names);

  for (const line of output.trim().split("\n")) {
    const match = auditLine.exec(line);
    assert.ok(match, `Malformed Lean audit line: ${line}`);
    const [, name, dependencies] = match;
    assert.ok(
      name !== undefined && missing.delete(name),
      `Unexpected or repeated theorem: ${name}`
    );

    for (const axiom of dependencies?.split(", ") ?? []) {
      assert.ok(
        allowed.has(axiom),
        `${name} depends on forbidden axiom ${axiom}`
      );
    }
  }

  assert.equal(
    missing.size,
    0,
    `Missing Lean audit: ${[...missing].join(", ")}`
  );
};

const checkNegativeControl = Effect.fnUntraced(function* checkNegativeControl(
  lake: string
) {
  const fs = yield* FileSystem.FileSystem;

  const directory = yield* fs.makeTempDirectoryScoped({
    prefix: "capability-audit-",
  });

  const file = `${directory}/Negative.lean`;
  yield* fs.writeFileString(
    file,
    "theorem Negative : False := by sorry\n#print axioms Negative\n"
  );

  const output = yield* runChild(
    ChildProcess.make(lake, ["env", "lean", file], { cwd: formal })
  );

  const report = output
    .split("\n")
    .filter((line) => !line.includes("warning: declaration uses"))
    .join("\n");

  assert.throws(
    () => {
      audit(report, ["Negative"]);
    },
    {
      message: "Negative depends on forbidden axiom sorryAx",
    }
  );
  process.stdout.write("Negative control rejected sorryAx\n");
}, Effect.scoped);

const check = Effect.gen(function* check() {
  const lean = Option.getOrUndefined(yield* discover("lean"));
  const lake = Option.getOrUndefined(yield* discover("lake"));
  const actions = yield* Config.option(Config.String("GITHUB_ACTIONS"));

  if (lean === undefined && lake === undefined && Option.isNone(actions)) {
    process.stderr.write(
      `::warning::not-checked: Lean ${version} not installed; see packages/capability/formal/README.md\n`
    );

    return;
  }

  assert.ok(
    lean !== undefined && lake !== undefined,
    `Lean ${version} and Lake are required. See packages/capability/formal/README.md`
  );

  const leanVersion = yield* runChild(
    ChildProcess.make(lean, ["--version"], { cwd: formal })
  );

  const lakeVersion = yield* runChild(
    ChildProcess.make(lake, ["--version"], { cwd: formal })
  );

  assert.ok(leanVersion.startsWith(`Lean (version ${version},`), leanVersion);
  assert.ok(
    lakeVersion.trim().endsWith(`(Lean version ${version})`),
    lakeVersion
  );
  yield* runChild(
    ChildProcess.make(lake, ["build"], {
      cwd: formal,
      stdout: "inherit",
      stderr: "inherit",
    })
  );

  const output = yield* runChild(
    ChildProcess.make(lake, ["env", "lean", "Audit.lean"], { cwd: formal })
  );

  audit(output, theorems);
  process.stdout.write(output);
  yield* checkNegativeControl(lake);
  yield* runChild(
    ChildProcess.make(lean, ["Mailwatch.lean"], {
      cwd: `${formal}/../../mailwatch/formal`,
      stdout: "inherit",
      stderr: "inherit",
    })
  );
  yield* runChild(
    ChildProcess.make("vitest", ["run", "--config", "vitest.lean.config.ts"], {
      cwd: `${import.meta.dirname}/..`,
      stdout: "inherit",
      stderr: "inherit",
    })
  );
});

NodeRuntime.runMain(check.pipe(Effect.provide(NodeServices.layer)));
