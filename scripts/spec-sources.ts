import { Effect, FileSystem, Option, Path, Schema } from "effect";

import { specLedgerLinks } from "../packages/spec/src/ledger.ts";

const rootUrl = new URL("../", import.meta.url);

const decodeRules = Schema.decodeUnknownEffect(
  Schema.Struct({
    default: Schema.Struct({
      rules: Schema.Record(Schema.String, Schema.Unknown),
    }),
  })
);

const decodeConfig = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      compilerOptions: Schema.Struct({
        noUncheckedIndexedAccess: Schema.optional(Schema.Boolean),
        plugins: Schema.Array(
          Schema.Struct({
            diagnosticSeverity: Schema.Record(Schema.String, Schema.String),
            effectFn: Schema.optional(Schema.Array(Schema.String)),
            name: Schema.Literal("@effect/language-service"),
          })
        ),
      }),
    })
  )
);

class RuleImportFailure extends Schema.TaggedError<
  RuleImportFailure,
  { readonly brand: unique symbol }
>()("RuleImportFailure", { file: Schema.String, cause: Schema.Defect() }) {}

const ruleNames = Effect.fnUntraced(function* ruleNames(file: string) {
  const module: unknown = yield* Effect.tryPromise({
    try: () => import(new URL(file, rootUrl).href),
    catch: (cause) => new RuleImportFailure({ file, cause }),
  });

  const plugin = yield* decodeRules(module);

  return Object.keys(plugin.default.rules);
});

const readRules = Effect.fnUntraced(function* readRules(root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scripts = yield* fs.readDirectory(path.join(root, "scripts"));

  const plugins = scripts.flatMap((file) =>
    /^oxlint-plugin-.*\.ts$/u.test(file) ? [`scripts/${file}`] : []
  );

  const registered = yield* Effect.forEach(
    [
      ...plugins,
      "tools/oxlint/anti-slop/index.ts",
      "tools/oxlint/anti-slop/effect/index.ts",
      "tools/oxlint/landmines/index.ts",
    ],
    ruleNames
  );

  const configured = yield* ruleNames("oxlint.config.ts");

  const config = yield* decodeConfig(
    yield* fs.readFileString(path.join(root, "tsconfig.base.json"))
  );

  const { plugins: languageServices, ...compiler } = config.compilerOptions;

  return new Set([
    ...registered.flat(),
    ...configured.filter((rule) => rule.startsWith("xstate-effect/")),
    ...Object.keys(compiler),
    ...languageServices.flatMap((plugin) => [
      ...Object.keys(plugin.diagnosticSeverity),
      ...(plugin.effectFn === undefined ? [] : ["effectFn"]),
    ]),
  ]);
});

export const readSpecSources = Effect.fnUntraced(function* readSpecSources() {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* path.fromFileUrl(rootUrl);
  const markdown = yield* fs.readFileString(path.join(root, "SPEC.md"));
  const directory = "skills/rat-stack-mode/principles";

  const entries = yield* fs.readDirectoryEntries(path.join(root, directory));

  const principles = entries.flatMap(({ name, type }) =>
    type === "File" && name.endsWith(".md") ? [`${directory}/${name}`] : []
  );

  const files = new Set<string>();

  for (const link of new Set(specLedgerLinks(markdown))) {
    const target = path.resolveWithin(root, link);

    if (Option.isSome(target) && (yield* fs.exists(target.value))) {
      files.add(link);
    }
  }

  const rules = yield* readRules(root);

  const read = (file: string) => fs.readFileString(path.join(root, file));

  return {
    markdown,
    files,
    principles,
    rules,
    shelfAudit: yield* read("packages/swag/formal/Audit.lean"),
    capabilityAudit: yield* read("packages/capability/formal/Audit.lean"),
    authorityVectors: yield* read(
      "packages/capability/vectors/authority-boundary.v1.json"
    ),
    verdictVectors: yield* read(
      "packages/capability/vectors/verdict-lattice.v1.json"
    ),
  };
});
