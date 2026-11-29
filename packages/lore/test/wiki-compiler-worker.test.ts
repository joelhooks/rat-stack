import { builtinModules } from "node:module";
import { fileURLToPath } from "node:url";

import { WorkerBundle } from "@alchemy.run/cloudflare/Workers/Sources/Rolldown";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";

const builtins = new Set(builtinModules);

const isNodeImport = (id: string) => id.startsWith("node:") || builtins.has(id);

it.effect(
  "the public wiki compiler bundles for workerd without Node compatibility",
  () =>
    Effect.gen(function* workerSafeCompiler() {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const bundler = yield* WorkerBundle;

      const bundle = yield* bundler.build({
        compatibility: { date: "2026-05-28", flags: [] },
        entry: { kind: "external" },
        extraOptions: {
          input: {
            plugins: [
              {
                name: "wiki-no-node-imports",
                resolveId(id) {
                  if (id.startsWith("node:")) {
                    throw new Error(`The wiki compiler imports ${id}.`);
                  }

                  return null;
                },
                generateBundle(_options, files) {
                  for (const chunk of Object.values(files)) {
                    if (chunk.type === "chunk") {
                      for (const id of [
                        ...chunk.imports,
                        ...chunk.dynamicImports,
                      ]) {
                        if (isNodeImport(id)) {
                          throw new Error(
                            `The wiki compiler bundle imports ${id}.`
                          );
                        }
                      }
                    }
                  }
                },
              },
            ],
          },
          output: { dir: directory },
          preserveEntrySignatures: "strict",
        },
        id: "WikiCompiler",
        main: fileURLToPath(
          import.meta.resolve("@rat-stack/lore/wiki-compiler")
        ),
        stack: { name: "WikiCompiler", stage: "test" },
      });

      const code = bundle.files.map((file) => file.content).join("\n");

      expect(code).toContain("compileWiki");
    }).pipe(Effect.provide(NodeServices.layer))
);
