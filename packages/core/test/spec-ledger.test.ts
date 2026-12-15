import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { specLedgerLinks, verifySpecLedger } from "@rat-stack/spec";
import { Effect, FileSystem, Option, Path, Schema } from "effect";

const rootUrl = new URL("../../../", import.meta.url);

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

const ruleNames = Effect.fnUntraced(function* ruleNames(file: string) {
  const module: unknown = yield* Effect.promise(
    () => import(new URL(file, rootUrl).href)
  );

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

it.effect(
  "SPEC.md links every principle and cites existing checks for each law",
  () =>
    Effect.gen(function* verifyRepository() {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* path.fromFileUrl(rootUrl);
      const markdown = yield* fs.readFileString(path.join(root, "SPEC.md"));
      const directory = "skills/rat-stack-mode/principles";

      const entries = yield* fs.readDirectoryEntries(
        path.join(root, directory)
      );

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
      const report = verifySpecLedger(markdown, { files, principles, rules });

      expect(report.failures).toEqual([]);
      expect(report.laws).toBeGreaterThanOrEqual(7);
      expect(report.principles).toBeGreaterThan(0);
      expect(report.rules).toBeGreaterThan(0);
    }).pipe(Effect.provide(NodeServices.layer))
);
