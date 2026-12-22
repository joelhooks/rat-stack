import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const DryRun = Schema.fromJsonString(
  Schema.Struct({
    tasks: Schema.Array(
      Schema.Struct({ hash: Schema.String, taskId: Schema.String })
    ),
  })
);

const newsInput = ".brain/data/cafe/news.json";

const contentInputs = [
  ".brain/resources/lore/cache-probe.svx",
  ".brain/areas/cache-probe.svx",
  ".brain/data/peers.json",
  newsInput,
  "skills/cache-probe/SKILL.md",
  "packages/og/assets/fonts/cache-probe.ttf",
  "AGENTS.md",
  "VISION.md",
  "README.md",
  "vendor/README.md",
  "packages/capability/src/cache-probe.ts",
  "apps/web/cache-probe.config.ts",
  "packages/core/cache-probe.config.ts",
  "scripts/cache-probe.ts",
  "tools/cache-probe.ts",
  "cache-probe.config.ts",
];

const tasks = ["build", "typecheck", "test", "generate", "check"];

const runtimeTask = "@rat-stack/interest#test:runtime";

it.layer(NodeServices.layer)("content task cache", (test) => {
  test.effect(
    "invalidates content readers, not unrelated root files",
    () =>
      Effect.gen(function* verifiesContentHashes() {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const root = path.resolve(import.meta.dirname, "../../..");
        const directory = yield* fileSystem.makeTempDirectoryScoped();

        const write = Effect.fnUntraced(function* writeFixture(
          relative: string,
          text: string
        ) {
          const destination = path.join(directory, relative);
          yield* fileSystem.makeDirectory(path.dirname(destination), {
            recursive: true,
          });
          yield* fileSystem.writeFileString(destination, text);
        });

        yield* write(
          "package.json",
          JSON.stringify({
            name: "content-cache-fixture",
            packageManager: "pnpm@11.3.0",
            private: true,
          })
        );
        yield* write(
          "pnpm-workspace.yaml",
          'packages:\n  - "apps/*"\n  - "packages/*"\n'
        );
        yield* write("pnpm-lock.yaml", 'lockfileVersion: "9.0"\n');
        yield* write(
          "apps/site/package.json",
          JSON.stringify({
            name: "@rat-stack/site",
            scripts: Object.fromEntries(
              [...tasks, "check:git-history"].map((task) => [task, "echo ok"])
            ),
          })
        );

        const installed = yield* fileSystem.exists(
          path.join(root, "packages/interest/package.json")
        );

        if (installed) {
          yield* write(
            "packages/interest/package.json",
            JSON.stringify({
              name: "@rat-stack/interest",
              scripts: { test: "echo ok", "test:runtime": "echo ok" },
            })
          );
          yield* write(
            "packages/interest/turbo.json",
            yield* fileSystem.readFileString(
              path.join(root, "packages/interest/turbo.json")
            )
          );
        }

        for (const pkg of [
          "code-snippets",
          "core",
          "devtools",
          "intake-live",
        ]) {
          yield* write(
            `packages/${pkg}/package.json`,
            JSON.stringify({ name: `@rat-stack/${pkg}` })
          );
        }

        yield* write(
          "apps/cli/package.json",
          JSON.stringify({ name: "@rat-stack/cli" })
        );

        yield* write(
          "turbo.json",
          yield* fileSystem.readFileString(path.join(root, "turbo.json"))
        );
        yield* Effect.forEach((input: string) => write(input, "before"))(
          contentInputs
        );
        yield* write("scratch/unrelated.txt", "before");

        const hashes = Effect.fnUntraced(function* readHashes() {
          const output = yield* spawner.string(
            ChildProcess.make(
              "node",
              [
                path.join(root, "node_modules/turbo/bin/turbo"),
                "run",
                ...tasks,
                "--filter=@rat-stack/site",
                ...(installed ? ["--filter=@rat-stack/interest"] : []),
                "--dry=json",
                "--cache=local:rw",
              ],
              { cwd: directory }
            )
          );

          const result = yield* Schema.decodeEffect(DryRun)(output);

          return Object.fromEntries(
            result.tasks
              .filter(
                ({ taskId }) =>
                  taskId.startsWith("@rat-stack/site#") ||
                  taskId === runtimeTask
              )
              .map(({ hash, taskId }) => [taskId, hash])
          );
        });

        const before = yield* hashes();
        expect(Object.keys(before)).toHaveLength(
          tasks.length + (installed ? 2 : 1)
        );
        expect(before["@rat-stack/site#check:git-history"]).toBeDefined();

        if (installed) {
          expect(before[runtimeTask]).toBeDefined();
        }

        yield* write("scratch/unrelated.txt", "after");
        const unrelated = yield* hashes();
        expect(unrelated["@rat-stack/site#build"]).toBe(
          before["@rat-stack/site#build"]
        );
        yield* Effect.forEach((input: string) =>
          Effect.gen(function* changesContentInput() {
            yield* write(input, "after");
            const after = yield* hashes();

            for (const task of tasks) {
              const taskId = `@rat-stack/site#${task}`;
              expect(after[taskId], `${input}: ${task}`).not.toBe(
                before[taskId]
              );
            }

            if (installed && input === newsInput) {
              expect(after[runtimeTask], input).toBe(before[runtimeTask]);
            }

            yield* write(input, "before");
          })
        )(contentInputs);
      }),
    { timeout: 30_000 }
  );
});
