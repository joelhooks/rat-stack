import { Effect, FileSystem, Option, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export const SpockScore = Schema.Struct({
  status: Schema.Literals([
    "checked",
    "proved",
    "failed",
    "not-checked",
    "skipped",
  ]),
  files: Schema.Natural,
  modelsPassed: Schema.Natural,
  modelsFailed: Schema.Natural,
  obligationsProved: Schema.Natural,
});

const model = {
  version: Schema.Literal(1),
  spec: Schema.NonEmptyString,
  model: Schema.NonEmptyString,
  expected: Schema.String,
  expectation_matched: Schema.Boolean,
  passed: Schema.Boolean,
  unchecked: Schema.Array(Schema.String),
  outcome: Schema.Struct({
    kind: Schema.String,
    message: Schema.optional(Schema.String),
  }),
};

const proof = Schema.Struct({
  ...model,
  obligations: Schema.Natural,
  proved: Schema.Natural,
  failed: Schema.Natural,
  unknown: Schema.Natural,
});

const decodeProof = Schema.decodeEffect(Schema.fromJsonString(proof));

const decodeModel = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Union([proof, Schema.Struct({ ...model, distinct: Schema.Natural })])
  )
);

const snapshot = Effect.fnUntraced(function* snapshot(
  specs: Option.Option<string>
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const roots = Option.isSome(specs)
    ? [specs.value]
    : yield* Effect.filter(["spec", "specs"], (dir) => fs.exists(dir));

  const directory = yield* fs.makeTempDirectoryScoped();
  const sources = new Map<string, string>();

  for (const root of roots) {
    const base = path.resolve(root);

    for (const name of yield* fs.readDirectory(root, { recursive: true })) {
      if (name.endsWith(".spock")) {
        const source = path.join(base, name);
        const copy = path.join(directory, path.basename(base), name);
        yield* fs.makeDirectory(path.dirname(copy), { recursive: true });
        yield* fs.copyFile(source, copy);
        sources.set(copy, source);
      }
    }
  }

  return { directory, sources };
});

const run = Effect.fnUntraced(function* run(command: ChildProcess.Command) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(command);

  const [stdout, stderr, exit] = yield* Effect.all(
    [
      child.stdout.pipe(Stream.decodeText, Stream.mkString),
      child.stderr.pipe(Stream.decodeText, Stream.mkString),
      child.exitCode,
    ],
    { concurrency: 3 }
  );

  return { stdout, stderr, exit };
}, Effect.scoped);

const optionalBinary = Effect.fnUntraced(function* optionalBinary(
  command: ChildProcess.Command
) {
  return yield* run(command).pipe(
    Effect.asSome,
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone)
  );
});

const spockPackage = Option.liftThrowable(
  () => new URL(import.meta.resolve("spock-cli/bin/spock"))
);

const complete = (row: typeof proof.Type) =>
  row.outcome.kind === "proved" &&
  row.obligations > 0 &&
  row.proved === row.obligations &&
  row.failed === 0 &&
  row.unknown === 0;

export const verifySpock = Effect.fn("verifySpock")(function* verifySpock(
  specs: Option.Option<string>,
  prove: boolean
) {
  const failures: string[] = [];
  const notChecked: string[] = [];
  let files = 0;
  let modelsPassed = 0;
  let modelsFailed = 0;
  let obligationsProved = 0;

  const score = (status: typeof SpockScore.Type.status) => ({
    spock: SpockScore.make({
      status,
      files,
      modelsPassed,
      modelsFailed,
      obligationsProved,
    }),
    failures,
    notChecked,
  });

  const check = Effect.gen(function* check() {
    const { directory, sources } = yield* snapshot(specs);
    files = sources.size;

    if (files === 0) {
      notChecked.push("No .spock files found");

      return score("skipped");
    }

    const path = yield* Path.Path;
    const pkg = spockPackage();

    const launcher = Option.isSome(pkg)
      ? [yield* path.fromFileUrl(pkg.value)]
      : [];

    const command = (...args: string[]) =>
      ChildProcess.make(
        launcher.length > 0 ? process.execPath : "spock",
        [...launcher, ...args],
        { stdin: "ignore" }
      );

    const fmt = yield* optionalBinary(command("fmt", "--check", directory));

    if (Option.isNone(fmt)) {
      notChecked.push("Install spock-cli or put spock on PATH");

      return score("not-checked");
    }

    if (fmt.value.exit !== 0) {
      failures.push(
        `spock fmt --check failed. ${fmt.value.stderr.trim() || fmt.value.stdout.trim()}`
      );
    }

    const targets: { file: string; model: string; label: string }[] = [];

    const checkDirectory = Effect.gen(function* checkDirectory() {
      const { stdout, stderr, exit } = yield* run(
        command("check", "--no-cache", "--json", directory)
      );

      const lines = stdout.split("\n").filter((line) => line.trim() !== "");
      let missingSolver = false;

      for (const line of lines) {
        const row = yield* decodeModel(line);
        const source = sources.get(row.spec);

        if (source === undefined) {
          failures.push(`Unexpected Spock result for ${row.spec}`);
          continue;
        }

        const label = `${source} ${row.model}`;

        if (row.outcome.message?.includes("`z3` not found") === true) {
          missingSolver = true;
          notChecked.push(`${label} needs Z3`);
        } else if (
          row.passed &&
          row.expectation_matched &&
          row.unchecked.length === 0 &&
          ("distinct" in row
            ? row.distinct > 0
            : row.expected !== "ok" || complete(row))
        ) {
          modelsPassed += 1;

          if (row.expected !== "ok") {
            continue;
          }

          if ("proved" in row) {
            obligationsProved += row.proved;
          } else {
            targets.push({ file: row.spec, model: row.model, label });
          }
        } else {
          modelsFailed += 1;
          failures.push(
            `${label} expected ${row.expected}, got ${row.outcome.message ?? row.outcome.kind}`
          );
        }
      }

      if (lines.length === 0 || (exit !== 0 && !missingSolver)) {
        failures.push(`spock check exited ${exit}. ${stderr.trim()}`);
      }
    });

    yield* checkDirectory;

    if (prove && targets.length > 0) {
      const solver = yield* optionalBinary(
        ChildProcess.make("z3", ["-version"])
      );

      if (Option.isNone(solver)) {
        notChecked.push("Install Z3 to prove safety");
      } else {
        const proveModel = Effect.fnUntraced(function* proveModel(
          target: (typeof targets)[number]
        ) {
          const { stdout, exit } = yield* run(
            command(
              "prove",
              "--no-cache",
              "--json",
              target.file,
              "--model",
              target.model
            )
          );

          const row = yield* decodeProof(stdout);
          const { label } = target;
          obligationsProved += row.proved;

          if (row.unchecked.length > 0) {
            notChecked.push(
              `${label} left ${row.unchecked.join(", ")} unchecked`
            );
          }

          if (row.failed > 0) {
            failures.push(
              `${label} unproved. ${row.failed} counterexamples to induction (${row.proved}/${row.obligations} obligations proved)`
            );
          } else if (row.unknown > 0 || row.outcome.kind === "unknown") {
            notChecked.push(`${label} has unknown proof obligations`);
          } else if (
            exit !== 0 ||
            row.spec !== target.file ||
            row.expected !== "ok" ||
            row.model !== target.model ||
            !row.passed ||
            !row.expectation_matched ||
            row.unchecked.length > 0 ||
            !complete(row)
          ) {
            failures.push(
              `${label} incomplete proof. ${row.outcome.message ?? `Spock exited ${exit}`} (${row.proved}/${row.obligations} obligations proved)`
            );
          }
        });

        yield* Effect.forEach(targets, proveModel, { discard: true });
      }
    }

    if (
      prove &&
      obligationsProved === 0 &&
      failures.length === 0 &&
      notChecked.length === 0
    ) {
      notChecked.push("No safety obligations to prove");
    }

    if (failures.length > 0) {
      return score("failed");
    }

    if (notChecked.length > 0) {
      return score("not-checked");
    }

    return score(prove ? "proved" : "checked");
  });

  return yield* check.pipe(
    Effect.scoped,
    Effect.catch((error) => {
      failures.push(error.message);

      return Effect.succeed(score("failed"));
    })
  );
});
