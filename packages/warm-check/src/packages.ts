import { Effect, FileSystem, Option, Path, Schema } from "effect";

import { sourcePattern } from "./checkout.js";

type ExportTarget =
  | string
  | null
  | readonly ExportTarget[]
  | { readonly [condition: string]: ExportTarget };

const ExportTargetSchema: Schema.Codec<ExportTarget> = Schema.Union([
  Schema.String,
  Schema.Null,
  Schema.Array(
    Schema.suspend((): Schema.Codec<ExportTarget> => ExportTargetSchema)
  ),
  Schema.Record(
    Schema.String,
    Schema.suspend((): Schema.Codec<ExportTarget> => ExportTargetSchema)
  ),
]);

const dependencyMap = Schema.optionalKey(
  Schema.Record(Schema.String, Schema.String)
);

const ManifestSchema = Schema.Struct({
  dependencies: dependencyMap,
  devDependencies: dependencyMap,
  exports: Schema.optionalKey(ExportTargetSchema),
  main: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  optionalDependencies: dependencyMap,
  peerDependencies: dependencyMap,
  types: Schema.optionalKey(Schema.String),
  typings: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.String),
});

type Manifest = typeof ManifestSchema.Type;

const decodeManifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(ManifestSchema)
);

export interface InstalledPackage {
  readonly directory: string;
  readonly manifest: Manifest;
  readonly name: string;
  readonly version: string;
}

export interface PackageModule {
  readonly file: string;
  readonly module: string;
}

const readManifest = Effect.fnUntraced(function* readManifest(file: string) {
  const fs = yield* FileSystem.FileSystem;

  return decodeManifest(
    yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""))
  );
});

const dependencyNames = (manifest: Manifest) =>
  Object.keys({
    ...manifest.dependencies,
    ...manifest.devDependencies,
    ...manifest.optionalDependencies,
    ...manifest.peerDependencies,
  });

const readInstalled = Effect.fnUntraced(function* readInstalled(
  link: string,
  name: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.realPath(link).pipe(Effect.option);

  if (Option.isNone(directory)) {
    return Option.none<InstalledPackage>();
  }

  const manifest = yield* readManifest(
    path.join(directory.value, "package.json")
  );

  return manifest.pipe(
    Option.map((value): InstalledPackage => ({
      directory: directory.value,
      manifest: value,
      name,
      version: value.version ?? "0.0.0",
    }))
  );
});

export const installedPackages = Effect.fn("WarmCheck.installedPackages")(
  function* installedPackages(
    configs: readonly string[],
    only: string | undefined
  ) {
    const path = yield* Path.Path;

    const workspaces = configs.flatMap((file) =>
      path.basename(file) === "package.json" ? [path.dirname(file)] : []
    );

    const links = yield* Effect.forEach(
      workspaces,
      (workspace) =>
        readManifest(path.join(workspace, "package.json")).pipe(
          Effect.map((manifest) =>
            Option.match(manifest, {
              onNone: () => [],
              onSome: (value) =>
                dependencyNames(value).flatMap((name) =>
                  only === undefined || name === only
                    ? [
                        {
                          link: path.join(workspace, "node_modules", name),
                          name,
                        },
                      ]
                    : []
                ),
            })
          )
        ),
      { concurrency: 32 }
    );

    const found = yield* Effect.forEach(
      links.flat(),
      ({ link, name }) => readInstalled(link, name),
      { concurrency: 32 }
    );

    const unique = new Map<string, InstalledPackage>();

    for (const item of found) {
      if (Option.isSome(item)) {
        const key = `${item.value.name}@${item.value.version}`;

        if (!unique.has(key)) {
          unique.set(key, item.value);
        }
      }
    }

    return [...unique.values()];
  }
);

const conditionOrder = ["types", "import", "node", "default", "require"];

const pickTarget = (target: ExportTarget): string | undefined => {
  if (Schema.is(Schema.String)(target)) {
    return target;
  }

  if (target === null) {
    return undefined;
  }

  if (Array.isArray(target)) {
    return target
      .map((item: ExportTarget) => pickTarget(item))
      .find((item) => item !== undefined);
  }

  const conditions = Object.entries(target);

  return conditionOrder
    .flatMap((condition) =>
      conditions
        .filter(([name]) => name === condition)
        .map(([, value]) => pickTarget(value))
    )
    .find((item) => item !== undefined);
};

const declarationPath = (target: string) =>
  /\.d\.[cm]?ts$|(?<!\.d)\.[cm]?tsx?$/u.test(target)
    ? target
    : target.replace(/\.(?<kind>[cm]?)jsx?$/u, ".d.$<kind>ts");

interface ExportEntry {
  readonly subpath: string;
  readonly target: string | undefined;
}

const exportEntries = ({
  exports,
  main,
  types,
  typings,
}: Manifest): readonly ExportEntry[] => {
  if (exports === undefined) {
    return [{ subpath: ".", target: types ?? typings ?? main ?? "index.js" }];
  }

  const isSubpathMap =
    exports !== null &&
    !Schema.is(Schema.String)(exports) &&
    !Array.isArray(exports) &&
    Object.keys(exports).some((key) => key.startsWith("."));

  return isSubpathMap
    ? Object.entries(exports).map(([subpath, target]) => ({
        subpath,
        target: pickTarget(target),
      }))
    : [{ subpath: ".", target: pickTarget(exports) }];
};

const patternMatch = (pattern: string, value: string) => {
  const [prefix = "", suffix = ""] = pattern.split("*");

  return value.length >= prefix.length + suffix.length &&
    value.startsWith(prefix) &&
    value.endsWith(suffix)
    ? value.slice(prefix.length, value.length - suffix.length)
    : undefined;
};

const isBlocked = (entries: readonly ExportEntry[], subpath: string) =>
  entries.some(
    ({ subpath: pattern, target }) =>
      target === undefined &&
      (pattern.includes("*")
        ? patternMatch(pattern, subpath) !== undefined
        : pattern === subpath)
  );

export const modulesOf = Effect.fnUntraced(function* modulesOf({
  directory,
  manifest,
  name,
}: InstalledPackage) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entries = exportEntries(manifest);
  const modules = new Map<string, string>();

  const add = (subpath: string, file: string) => {
    const module = path.join(name, subpath);

    if (!modules.has(module)) {
      modules.set(module, path.join(directory, file));
    }
  };

  for (const { subpath, target } of entries) {
    const declared = declarationPath(target ?? "");

    if (!sourcePattern.test(declared)) {
      continue;
    }

    if (!subpath.includes("*")) {
      add(subpath, declared);
      continue;
    }

    const base = path.dirname(declared.split("*")[0] ?? "./");

    const files = yield* fs
      .readDirectory(path.join(directory, base), { recursive: true })
      .pipe(Effect.orElseSucceed((): readonly string[] => []));

    for (const file of files) {
      const relative = `./${path.join(base, file)}`;
      const star = patternMatch(declared, relative);

      if (star !== undefined && !relative.includes("/node_modules/")) {
        const exported = subpath.replace("*", star);

        if (!isBlocked(entries, exported)) {
          add(exported, relative);
        }
      }
    }
  }

  const present = yield* Effect.forEach(
    [...modules],
    ([module, file]) =>
      fs.exists(file).pipe(
        Effect.orElseSucceed(() => false),
        Effect.map((exists): readonly PackageModule[] =>
          exists ? [{ file, module }] : []
        )
      ),
    { concurrency: 32 }
  );

  return present.flat();
});
