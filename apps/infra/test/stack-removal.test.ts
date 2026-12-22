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

import {
  linkDependency,
  readManifest,
} from "../../../packages/core/test/fixtures/removal.js";
import {
  cartridgePackage,
  infraCartridges,
} from "../../../scripts/cartridge-seams.ts";
import installedStack from "../alchemy.run.js";
import { services } from "./binding-services.js";

const decodeTsconfig = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))
);

const localWorkers = [
  { directory: "site", name: "@rat-stack/site" },
  { directory: "memes", name: "@rat-stack/memes-server" },
];

const copyFiles = Effect.fnUntraced(function* copyFiles(
  from: string,
  to: string,
  entries: readonly string[]
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  for (const entry of entries) {
    yield* fs.copy(path.join(from, entry), path.join(to, entry));
  }
});

const linkFiles = Effect.fnUntraced(function* linkFiles(
  from: string,
  to: string,
  entries: readonly string[]
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  for (const entry of entries) {
    yield* fs.symlink(path.join(from, entry), path.join(to, entry));
  }
});

const stackWorkspace = Effect.fnUntraced(function* stackWorkspace(
  removed?: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dirname, "../../..");
  const source = path.join(root, "apps/infra");

  const workspace = yield* fs.makeTempDirectoryScoped({
    prefix: "stack-removal-",
  });

  const infra = path.join(workspace, "apps/infra");
  yield* fs.makeDirectory(path.join(infra, "node_modules/@rat-stack"), {
    recursive: true,
  });

  yield* copyFiles(source, infra, ["alchemy.run.ts", "src", "package.json"]);

  const tsconfig = yield* decodeTsconfig(
    yield* fs.readFileString(path.join(source, "tsconfig.json"))
  );

  yield* fs.writeFileString(
    path.join(infra, "tsconfig.json"),
    JSON.stringify({ ...tsconfig, include: ["alchemy.run.ts", "src/**/*.ts"] })
  );

  for (const { directory, name } of localWorkers) {
    const app = path.join(root, "apps", directory);

    if (name === removed || !(yield* fs.exists(app))) {
      continue;
    }

    const target = path.join(workspace, "apps", directory);
    yield* fs.makeDirectory(target);

    yield* copyFiles(app, target, ["src", "package.json", "tsconfig.json"]);

    yield* linkFiles(app, target, ["node_modules"]);
    yield* fs.symlink(target, path.join(infra, "node_modules", name));
  }

  const content = "apps/site/dist/content";
  yield* fs.makeDirectory(path.join(workspace, content), { recursive: true });

  yield* linkFiles(root, workspace, [
    `${content}/assets`,
    `${content}/documents`,
    `${content}/manifest.json`,
    "apps/web",
    "node_modules",
    "tsconfig.base.json",
  ]);

  const { dependencies, devDependencies } = yield* readManifest(
    yield* fs.readFileString(path.join(source, "package.json"))
  );

  for (const name of Object.keys({ ...dependencies, ...devDependencies })) {
    if (
      name !== removed &&
      !localWorkers.some((worker) => worker.name === name)
    ) {
      yield* linkDependency(source, infra, name);
    }
  }

  return { infra, root, workspace };
});

const typecheck = Effect.fnUntraced(function* typecheck(
  root: string,
  cwd: string
) {
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const child = yield* spawner.spawn(
    ChildProcess.make(
      path.join(root, "node_modules/.bin/tsrs"),
      ["--noEmit", "--pretty", "false", "--project", "tsconfig.json"],
      { cwd }
    )
  );

  const output = yield* Stream.mkString(Stream.decodeText(child.all));

  return {
    errors: output.split("\n").filter((line) => /\berror TS\d+:/u.test(line)),
    status: yield* child.exitCode,
  };
});

const declaredResources = (stack: typeof installedStack) =>
  stack.pipe(
    Effect.map((compiled) =>
      Object.keys(compiled.resources).toSorted((left, right) =>
        left.localeCompare(right)
      )
    ),
    Effect.provide(services({}))
  );

const decodeStackModule = Schema.decodeUnknownEffect(
  Schema.Struct({
    default: Schema.declare<typeof installedStack>(
      (input): input is typeof installedStack => Effect.isEffect(input)
    ),
  })
);

const removeCartridge = Effect.fnUntraced(function* removeCartridge({
  fallback,
  name,
  seam,
  specifier,
}: (typeof infraCartridges)[number]) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const { infra, root, workspace } = yield* stackWorkspace(
    cartridgePackage(name)
  );

  yield* fs.copyFile(
    path.join(workspace, fallback),
    path.join(workspace, seam)
  );

  const { default: stack } = yield* Effect.promise(
    () => import(path.join(infra, "alchemy.run.ts"))
  ).pipe(Effect.flatMap(decodeStackModule));

  const resources = yield* declaredResources(stack);

  yield* fs.writeFileString(
    path.join(infra, "src/retained.ts"),
    `export * from "${specifier}";\n`
  );

  return { ...(yield* typecheck(root, infra)), resources };
});

const bindingRemovals = [
  {
    binding: "the Website declaration behind the gateway",
    file: "apps/infra/alchemy.run.ts",
    line: "  const website = yield* Website;\n",
    failure: "Cannot find name 'website'",
  },
  {
    binding: "the rate limit binding Layer",
    file: "apps/site/src/worker.ts",
    line: "      Cloudflare.Workers.RateLimitBinding,\n",
    failure: "is not assignable to parameter of type 'Effect<",
  },
  {
    binding: "the R2 bucket binding Layer",
    file: "apps/memes/src/memes-worker.ts",
    line: "        Cloudflare.R2.ReadWriteBucketBinding,\n",
    failure: "is not assignable to parameter of type 'Effect<",
  },
] as const;

const removeBinding = Effect.fnUntraced(function* removeBinding({
  file,
  line,
}: (typeof bindingRemovals)[number]) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { infra, root, workspace } = yield* stackWorkspace();
  const target = path.join(workspace, file);

  if (!(yield* fs.exists(target))) {
    return null;
  }

  const original = yield* fs.readFileString(target);
  expect(original.split(line)).toHaveLength(2);
  yield* fs.writeFileString(target, original.replace(line, ""));

  return yield* typecheck(root, infra);
});

class Removals extends Context.Service<
  Removals,
  {
    readonly bindings: ReadonlyMap<
      string,
      Effect.Success<ReturnType<typeof removeBinding>>
    >;
    readonly cartridges: ReadonlyMap<
      string,
      Effect.Success<ReturnType<typeof removeCartridge>>
    >;
  }
>()("@rat-stack/infra/test/stack-removal.test/Removals") {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* runRemovals() {
      const cartridges = yield* Effect.forEach(
        infraCartridges,
        (entry) =>
          removeCartridge(entry).pipe(
            Effect.map((result) => [entry.name, result] as const)
          ),
        { concurrency: 2 }
      );

      const bindings = yield* Effect.forEach(
        bindingRemovals,
        (entry) =>
          removeBinding(entry).pipe(
            Effect.map((result) => [entry.binding, result] as const)
          ),
        { concurrency: 2 }
      );

      return {
        bindings: new Map(bindings),
        cartridges: new Map(cartridges),
      };
    })
  ).pipe(Layer.provide(NodeServices.layer));
}

it.layer(Removals.layer, { timeout: "2 minutes" })(
  "the production Stack",
  (test) => {
    for (const { name, resources, specifier } of infraCartridges) {
      test.effect(
        `typechecks without ${name} and rejects only a retained import`,
        () =>
          Effect.gen(function* checkRetainedImport() {
            const { cartridges } = yield* Removals;
            const removal = cartridges.get(name);
            expect(removal?.status).not.toBe(0);
            expect(removal?.errors).toEqual([
              expect.stringContaining(
                `src/retained.ts(1,15): error TS2307: Cannot find module '${specifier}'`
              ),
            ]);
          })
      );

      test.effect(
        `drops only the resources ${name} owns when its seam is off`,
        () =>
          Effect.gen(function* checkDeclaredResources() {
            const { cartridges } = yield* Removals;
            const owned = new Set<string>(resources);
            const installed = yield* declaredResources(installedStack);

            expect(installed.filter((fqn) => owned.has(fqn))).toEqual(
              resources
            );
            expect(cartridges.get(name)?.resources).toEqual(
              installed.filter((fqn) => !owned.has(fqn))
            );
          })
      );
    }

    for (const { binding, failure, file } of bindingRemovals) {
      test.effect(`stops compiling without ${binding}`, () =>
        Effect.gen(function* checkRemovedBinding() {
          const { bindings } = yield* Removals;
          const removal = bindings.get(binding);

          if (removal === null) {
            return;
          }

          const name = file.slice(file.lastIndexOf("/") + 1);

          const owned = removal?.errors.filter((error) =>
            error.includes(`${name}(`)
          );

          expect(removal?.status).not.toBe(0);
          expect(owned, removal?.errors.join("\n")).toContainEqual(
            expect.stringContaining(failure)
          );
        })
      );
    }
  }
);
