import {
  existsSync,
  readFileSync,
  // @effect-diagnostics-next-line nodeBuiltinImport:off -- This hook helper reads the disposable checkout's Turbo files and Git path list synchronously.
} from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Git and Turbo globs use POSIX paths on every host.
import path from "node:path";

import { Schema } from "effect";

const Workspace = Schema.Struct({ name: Schema.String, path: Schema.String });

const decodeInventory = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      packages: Schema.Struct({ items: Schema.Array(Workspace) }),
    })
  )
);

const decodeConfig = Schema.decodeSync(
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

const [inventory = "", ...changedPaths] = readFileSync(0, "utf-8").split("\0");

const workspacePaths = decodeInventory(inventory).packages.items;

const outside = changedPaths.filter(
  (file) =>
    !workspacePaths.some((workspace) => file.startsWith(`${workspace.path}/`))
);

const rootPrefix = "$TURBO_ROOT$/";

const readsRoot = (inputs: readonly string[]) =>
  inputs.some(
    (input) =>
      input.startsWith(rootPrefix) &&
      outside.some((file) =>
        path.posix.matchesGlob(file, input.slice(rootPrefix.length))
      )
  );

const matchingTasks = (file: string) =>
  Object.entries(decodeConfig(readFileSync(file, "utf-8")).tasks ?? {}).filter(
    ([, task]) => readsRoot(task.inputs ?? [])
  );

const selectors = () => {
  if (outside.length === 0) {
    return [];
  }

  if (
    [
      "turbo.jsonc",
      ...workspacePaths.map((workspace) =>
        path.join(workspace.path, "turbo.jsonc")
      ),
    ].some((file) => existsSync(file))
  ) {
    return ["full"];
  }

  const rootTasks = matchingTasks("turbo.json");

  return workspacePaths.flatMap(({ name, path: directory }) => {
    const config = path.join(directory, "turbo.json");

    const rootMatch = rootTasks.some(
      ([task]) => !task.includes("#") || task.startsWith(`${name}#`)
    );

    return rootMatch || (existsSync(config) && matchingTasks(config).length > 0)
      ? [`--filter=...${name}`]
      : [];
  });
};

process.stdout.write(selectors().join("\n"));
