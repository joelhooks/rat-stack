import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Path,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const decodeReport = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      attempts: Schema.Array(Schema.String),
      isEffect: Schema.Boolean,
      stackName: Schema.NullOr(Schema.String),
    })
  )
);

const importInSandbox = Effect.fnUntraced(function* importInSandbox(
  entry: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const infra = path.resolve(import.meta.dirname, "..");
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "stack-purity-" });

  const child = yield* spawner.spawn(
    ChildProcess.make(
      process.execPath,
      [
        "--permission",
        "--allow-addons",
        "--allow-fs-read=*",
        ...(process.allowedNodeEnvironmentFlags.has("--allow-net")
          ? ["--allow-net"]
          : []),
        "--import",
        path.join(infra, "node_modules/alchemy/bin/register-oxc.js"),
        path.join(infra, "test/fixtures/import-stack.ts"),
        entry,
      ],
      {
        cwd: infra,
        env: {
          ALCHEMY_TRANSFORM_CACHE: "0",
          HOME: home,
          NODE_DISABLE_COMPILE_CACHE: "1",
        },
        extendEnv: false,
      }
    )
  );

  const [output, errors, status] = yield* Effect.all(
    [
      Stream.mkString(Stream.decodeText(child.stdout)),
      Stream.mkString(Stream.decodeText(child.stderr)),
      child.exitCode,
    ],
    { concurrency: "unbounded" }
  );

  expect(status, errors).toBe(0);

  return yield* decodeReport(output);
});

const deployingModule = [
  'import { spawn } from "node:child_process";',
  'import { writeFile } from "node:fs/promises";',
  "const swallow = () => undefined;",
  'try { spawn("true"); } catch { swallow(); }',
  'writeFile("state.json", "{}").catch(swallow);',
  'setImmediate(() => { fetch("http://127.0.0.1:65000/").catch(swallow); });',
  'export default "deployed";',
].join("\n");

class Imports extends Context.Service<
  Imports,
  Record<
    "deploying" | "preview" | "production",
    Effect.Success<ReturnType<typeof importInSandbox>>
  >
>()("@rat-stack/infra/test/stack-purity.test/Imports") {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* importModules() {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const infra = path.resolve(import.meta.dirname, "..");

      const directory = yield* fs.makeTempDirectoryScoped({
        prefix: "deploying-stack-",
      });

      const deploying = path.join(directory, "alchemy.run.ts");
      yield* fs.writeFileString(deploying, deployingModule);

      return yield* Effect.all(
        {
          deploying: importInSandbox(deploying),
          preview: importInSandbox(path.join(infra, "alchemy.preview.ts")),
          production: importInSandbox(path.join(infra, "alchemy.run.ts")),
        },
        { concurrency: 2 }
      );
    })
  ).pipe(Layer.provide(NodeServices.layer));
}

it.layer(Imports.layer, { timeout: "1 minute" })(
  "importing a Stack module",
  (test) => {
    for (const [stage, stackName] of [
      ["production", "RatStack"],
      ["preview", "RatStackPreview"],
    ] as const) {
      test.effect(
        `the ${stage} Stack writes, spawns and connects to nothing without credentials`,
        () =>
          Effect.gen(function* checkImport() {
            const imports = yield* Imports;

            expect(imports[stage]).toEqual({
              attempts: [],
              isEffect: true,
              stackName,
            });
          })
      );
    }

    test.effect(
      "the probe reports a module that deploys while it is imported",
      () =>
        Effect.gen(function* checkDeployingModule() {
          const { deploying } = yield* Imports;

          expect(deploying).toEqual({
            attempts: [
              "child_process.spawn",
              "fs.promises.writeFile",
              "net.Socket.connect",
            ],
            isEffect: false,
            stackName: null,
          });
        })
    );
  }
);
