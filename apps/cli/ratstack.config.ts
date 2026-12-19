import { NodeServices } from "@effect/platform-node";
import {
  AuthorityInput,
  AuthorityVerdict,
} from "@rat-stack/capability/authority";
import { Effect, FileSystem, Option, Path, Schema } from "effect";
import { defineConfig } from "vite";
import type { Plugin } from "vite";

import { typeOf } from "../../packages/capability/src/catalog-model.js";

const PackageManifest = Schema.fromJsonString(
  Schema.Struct({
    license: Schema.optional(Schema.String),
    name: Schema.String,
    version: Schema.String,
  })
);

const licenseFile = /^(?:licen[cs]e|copying)(?:\.(?:md|txt))?$/iu;

const thirdPartyLicenses = Effect.fn("thirdPartyLicenses")(
  function* thirdPartyLicenses(moduleIds: readonly string[]) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const packageRoot = Effect.fn("packageRoot")(function* packageRoot(
      moduleId: string
    ) {
      let directory = path.dirname(
        moduleId.replace(/^\0/u, "").split("?")[0] ?? ""
      );

      while (directory !== path.dirname(directory)) {
        if (yield* fs.exists(path.join(directory, "package.json"))) {
          return Option.some(directory);
        }

        directory = path.dirname(directory);
      }

      return Option.none<string>();
    });

    const roots = new Set<string>();

    for (const moduleId of moduleIds) {
      const root = yield* packageRoot(moduleId);

      if (Option.isSome(root)) {
        roots.add(root.value);
      }
    }

    const sections: { readonly name: string; readonly text: string }[] = [];

    for (const root of roots) {
      const manifest = yield* fs
        .readFileString(path.join(root, "package.json"))
        .pipe(Effect.flatMap(Schema.decodeUnknownEffect(PackageManifest)));

      if (!manifest.name.startsWith("@rat-stack/")) {
        const file = (yield* fs.readDirectory(root)).find((name) =>
          licenseFile.test(name)
        );

        const text =
          file === undefined
            ? "No license file is published with this package."
            : `\`\`\`text\n${(yield* fs.readFileString(path.join(root, file))).trim()}\n\`\`\``;

        sections.push({
          name: manifest.name,
          text: [
            `## ${manifest.name}@${manifest.version}`,
            `License: ${manifest.license ?? "not declared"}`,
            text,
          ].join("\n\n"),
        });
      }
    }

    return [
      "# Third-party licenses",
      "The ratstack bundle includes these packages. rat-stack itself is MIT licensed.",
      ...sections
        .toSorted((a, b) => a.name.localeCompare(b.name))
        .map((section) => section.text),
    ].join("\n\n");
  }
);

const conformanceAssets = Effect.gen(function* conformanceAssets() {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const entry = new URL(
    import.meta.resolve("@rat-stack/capability/conformance")
  );

  const assets = [];

  for (const fileName of [
    "conformance.js",
    "conformance.d.ts",
    "verdict.js",
    "verdict.d.ts",
    "vectors/authority-boundary.v1.json",
    "vectors/verdict-lattice.v1.json",
  ]) {
    const url = fileName.startsWith("vectors/")
      ? new URL(`../${fileName}`, entry)
      : new URL(fileName, entry);

    const source = yield* fs.readFileString(yield* path.fromFileUrl(url));
    assets.push({ fileName, source });
  }

  return [
    ...assets,
    {
      fileName: "authority-matrix.d.ts",
      source: [
        `export type AuthorityFacts = ${typeOf(Schema.toJsonSchemaDocument(AuthorityInput).schema)};`,
        `export type Verdict = ${typeOf(Schema.toJsonSchemaDocument(AuthorityVerdict).schema)};`,
        "",
      ].join("\n"),
    },
  ];
});

const packageAssetsPlugin = (): Plugin => ({
  // @effect-diagnostics-next-line asyncFunction:off -- Vite awaits generateBundle as a plugin hook, so this is the edge where the Effect program runs.
  async generateBundle(_options, bundle) {
    const moduleIds = Object.values(bundle).flatMap((output) =>
      output.type === "chunk" ? output.moduleIds : []
    );

    const [source, assets] = await Effect.runPromise(
      Effect.all([thirdPartyLicenses(moduleIds), conformanceAssets]).pipe(
        Effect.provide(NodeServices.layer)
      )
    );

    for (const asset of assets) {
      this.emitFile({ ...asset, type: "asset" });
    }

    this.emitFile({
      fileName: "THIRD_PARTY_LICENSES.md",
      source,
      type: "asset",
    });
  },
  name: "ratstack-package-assets",
});

const packagedModules = {
  "@rat-stack/capability/conformance": "./conformance.js",
  "@rat-stack/capability/vectors/authority-boundary.v1.json":
    "./vectors/authority-boundary.v1.json",
  "@rat-stack/capability/vectors/verdict-lattice.v1.json":
    "./vectors/verdict-lattice.v1.json",
};

export default defineConfig({
  build: {
    emptyOutDir: true,
    minify: false,
    outDir: "dist/npm",
    rolldownOptions: {
      external: Object.keys(packagedModules),
      experimental: { importAttributes: true },
      output: { entryFileNames: "ratstack.js", paths: packagedModules },
    },
    ssr: "src/ratstack.ts",
    target: "node24",
  },
  plugins: [packageAssetsPlugin()],
  publicDir: "npm/ratstack",
  ssr: { noExternal: true, target: "node" },
});
