import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const runWithoutLean = Effect.fnUntraced(function* runWithoutLean(
  environment: Readonly<Record<string, string>>
) {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const empty = yield* fs.makeTempDirectoryScoped();

  const child = yield* spawner.spawn(
    ChildProcess.make(
      process.execPath,
      [`${import.meta.dirname}/../scripts/check-lean.ts`],
      { env: { ...environment, HOME: empty, PATH: empty }, extendEnv: false }
    )
  );

  const [stdout, stderr, code] = yield* Effect.all(
    [
      child.stdout.pipe(Stream.decodeText, Stream.mkString),
      child.stderr.pipe(Stream.decodeText, Stream.mkString),
      child.exitCode,
    ],
    { concurrency: 3 }
  );

  return { code, output: `${stdout}${stderr}` };
}, Effect.scoped);

it.layer(NodeServices.layer)("Shelf audit without Lean", (test) => {
  test.effect("reports the proof as not-checked on a local machine", () =>
    Effect.gen(function* localRun() {
      const { code, output } = yield* runWithoutLean({});
      expect(code).toBe(0);
      expect(output).toContain("::warning::not-checked: Lean 4.37.0");
      expect(output).not.toContain("Shelf.");
    })
  );

  test.effect("fails in GitHub Actions", () =>
    Effect.gen(function* ciRun() {
      const { code, output } = yield* runWithoutLean({
        GITHUB_ACTIONS: "true",
      });

      expect(code).not.toBe(0);
      expect(output).toContain("Lean 4.37.0 and Lake are required");
    })
  );
});
