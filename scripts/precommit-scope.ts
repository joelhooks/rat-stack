import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Path, Schema, Stdio, Stream } from "effect";
import { minimatch } from "minimatch";

const Workspace = Schema.Struct({ name: Schema.String, path: Schema.String });

const decodeInventory = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      packages: Schema.Struct({ items: Schema.Array(Workspace) }),
    })
  )
);

const decodeConfig = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      tasks: Schema.optionalKey(
        Schema.Record(
          Schema.String,
          Schema.Struct({
            inputs: Schema.optionalKey(Schema.Array(Schema.String)),
          })
        )
      ),
    })
  )
);

const rootPrefix = "$TURBO_ROOT$/";

const selectors = Effect.fnUntraced(function* selectors(
  inventory: string,
  changedPaths: readonly string[]
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspacePaths = (yield* decodeInventory(inventory)).packages.items;

  const outside = changedPaths.filter(
    (file) =>
      !workspacePaths.some((workspace) => file.startsWith(`${workspace.path}/`))
  );

  if (outside.length === 0) {
    return [];
  }

  for (const file of [
    "turbo.jsonc",
    ...workspacePaths.map((workspace) =>
      path.join(workspace.path, "turbo.jsonc")
    ),
  ]) {
    if (yield* fs.exists(file)) {
      return ["full"];
    }
  }

  const readsRoot = (inputs: readonly string[]) =>
    inputs.some(
      (input) =>
        input.startsWith(rootPrefix) &&
        outside.some((file) =>
          minimatch(file, input.slice(rootPrefix.length), {
            platform: "linux",
            nocase:
              process.platform === "win32" || process.platform === "darwin",
            windowsPathsNoEscape: true,
            nonegate: true,
            nocomment: true,
            optimizationLevel: 2,
            nocaseMagicOnly: true,
          })
        )
    );

  const matchingTasks = Effect.fnUntraced(function* matchingTasks(
    file: string
  ) {
    const config = yield* decodeConfig(yield* fs.readFileString(file));

    return Object.entries(config.tasks ?? {}).filter(([, task]) =>
      readsRoot(task.inputs ?? [])
    );
  });

  const rootTasks = yield* matchingTasks("turbo.json");
  const filters = [];

  for (const { name, path: directory } of workspacePaths) {
    const config = path.join(directory, "turbo.json");

    const rootMatch = rootTasks.some(
      ([task]) => !task.includes("#") || task.startsWith(`${name}#`)
    );

    if (
      rootMatch ||
      ((yield* fs.exists(config)) && (yield* matchingTasks(config)).length > 0)
    ) {
      filters.push(`--filter=...${name}`);
    }
  }

  return filters;
});

NodeRuntime.runMain(
  Effect.gen(function* main() {
    const stdio = yield* Stdio.Stdio;
    const input = yield* Stream.mkString(Stream.decodeText(stdio.stdin));
    const [inventory = "", ...changedPaths] = input.split("\0");
    const filters = yield* selectors(inventory, changedPaths);
    process.stdout.write(filters.join("\n"));
  }).pipe(Effect.provide(NodeServices.layer))
);
