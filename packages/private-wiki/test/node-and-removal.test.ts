import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  AccessGate,
  PrivateWiki,
  handlePrivateWikiRequest,
} from "../src/index.js";
import {
  loadCorpusFromDirectory,
  prerenderPrivateWiki,
  privateWikiDirectoryLayer,
} from "../src/node.js";
import { syntheticConfig, writeSyntheticCorpusToDirectory } from "./fixture.js";

const repoRoot = Path.Path.pipe(
  Effect.map((path) => path.resolve(import.meta.dirname, "../../.."))
);

describe("node filesystem loader and static prerenderer", () => {
  it.layer(NodeServices.layer)("directory corpus and prerender", (test) => {
    test.effect(
      "loads from disk, reloads when version files change, and prerenders static artifacts",
      () =>
        Effect.gen(function* verifyNodeAdapter() {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;

          const corpusDir = yield* fs.makeTempDirectoryScoped({
            prefix: "private-wiki-corpus-",
          });

          const outDir = yield* fs.makeTempDirectoryScoped({
            prefix: "private-wiki-dist-",
          });

          yield* writeSyntheticCorpusToDirectory(corpusDir);

          const loaded = yield* loadCorpusFromDirectory(corpusDir);
          expect(loaded.pages.size).toBe(7);
          expect(loaded.bodies.get("ht-001")).toContain(
            "Tuning a Smoothing Plane"
          );

          const dirLayer = Layer.mergeAll(
            privateWikiDirectoryLayer(corpusDir, syntheticConfig),
            AccessGate.open
          );

          const initial = yield* handlePrivateWikiRequest(
            new Request("https://wiki.internal/llms.txt")
          ).pipe(Effect.provide(dirLayer));

          expect(initial.status).toBe(200);
          expect(yield* Effect.promise(() => initial.text())).toContain(
            "Cedar Bench Field Notes"
          );

          yield* fs.writeFileString(
            path.join(corpusDir, "llms.txt"),
            "# Cedar Bench Field Notes\n\nUpdated corpus banner."
          );

          const reloaded = yield* PrivateWiki.pipe(
            Effect.flatMap((wiki) => wiki.snapshot),
            Effect.provide(dirLayer)
          );

          expect(reloaded.llmsTxt).toContain("Updated corpus banner.");

          const receipt = yield* prerenderPrivateWiki({
            compressGzip: true,
            config: syntheticConfig,
            corpusDir,
            outDir,
          });

          expect(receipt.brokenLinks).toBe(0);
          expect(receipt.pagesWritten).toBeGreaterThanOrEqual(10);
          expect(receipt.sourcesWritten).toBe(7);
          expect(receipt.redirectsWritten).toBe(1);

          const siteLink = path.join(outDir, "site");
          expect(yield* fs.exists(path.join(siteLink, "index.html"))).toBe(
            true
          );
          expect(
            yield* fs.exists(path.join(siteLink, "wiki/ht-001.html"))
          ).toBe(true);
          expect(
            yield* fs.exists(path.join(siteLink, "wiki/ht-001.json"))
          ).toBe(true);
          expect(yield* fs.exists(path.join(siteLink, "wiki/ht-001.md"))).toBe(
            true
          );
          expect(
            yield* fs.exists(path.join(siteLink, "search-index.json"))
          ).toBe(true);
          expect(yield* fs.exists(path.join(siteLink, "llms.txt"))).toBe(true);
          expect(yield* fs.exists(path.join(siteLink, "_redirects.json"))).toBe(
            true
          );
          expect(
            yield* fs.exists(path.join(siteLink, "assets/reader.css"))
          ).toBe(true);
        })
    );
  });
});

describe("cartridge push-in and pull-out removal proof", () => {
  it.layer(NodeServices.layer)("consumer seam removal", (test) => {
    test.effect(
      "mounts in one line, removes cleanly via README recipe, and rejects a retained import",
      () =>
        Effect.gen(function* verifyCartridgeRemoval() {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          const root = yield* repoRoot;

          const consumerDir = yield* fs.makeTempDirectoryScoped({
            prefix: "private-wiki-removal-",
          });

          const readme = yield* fs.readFileString(
            path.join(root, "packages/private-wiki/README.md")
          );

          const [, removalSection] = readme.split("## Remove the cartridge");

          const fallbackBlock = removalSection
            ?.split("```ts")[1]
            ?.split("```")[0];

          expect(fallbackBlock).toBeDefined();
          expect(fallbackBlock).toContain("@rat-stack/private-wiki/off");

          yield* fs.makeDirectory(path.join(consumerDir, "src"), {
            recursive: true,
          });
          yield* fs.makeDirectory(
            path.join(consumerDir, "node_modules/@rat-stack"),
            { recursive: true }
          );

          for (const dep of ["effect", "typescript"]) {
            yield* fs.symlink(
              path.join(root, "node_modules", dep),
              path.join(consumerDir, "node_modules", dep)
            );
          }

          yield* fs.symlink(
            path.join(root, "packages/capability"),
            path.join(consumerDir, "node_modules/@rat-stack/capability")
          );

          const cartridgeLink = path.join(
            consumerDir,
            "node_modules/@rat-stack/private-wiki"
          );

          yield* fs.symlink(
            path.join(root, "packages/private-wiki"),
            cartridgeLink
          );

          yield* fs.writeFileString(
            path.join(consumerDir, "package.json"),
            JSON.stringify({
              dependencies: {
                "@rat-stack/capability": "workspace:*",
                "@rat-stack/private-wiki": "workspace:*",
                effect: "4.2.0",
              },
              name: "private-wiki-consumer-fixture",
              private: true,
              type: "module",
            })
          );

          yield* fs.writeFileString(
            path.join(consumerDir, "tsconfig.json"),
            JSON.stringify({
              compilerOptions: {
                module: "NodeNext",
                moduleResolution: "NodeNext",
                noEmit: true,
                skipLibCheck: true,
                strict: true,
                target: "ES2023",
              },
              include: ["src/**/*.ts"],
            })
          );

          yield* fs.writeFileString(
            path.join(consumerDir, "src/wiki.ts"),
            [
              'import { AccessGate, PrivateWiki, handlePrivateWikiRequest } from "@rat-stack/private-wiki";',
              'import { Effect, Layer } from "effect";',
              "",
              "const layer = Layer.mergeAll(PrivateWiki.fromSources({}), AccessGate.open);",
              "",
              "export const serve = (request: Request) =>",
              "  handlePrivateWikiRequest(request).pipe(Effect.provide(layer));",
              "",
            ].join("\n")
          );

          yield* fs.writeFileString(
            path.join(consumerDir, "src/app.ts"),
            [
              'import { serve } from "./wiki.js";',
              "",
              "export const handle = (request: Request) => serve(request);",
              "",
            ].join("\n")
          );

          const runCheck = Effect.fnUntraced(function* runCheck() {
            const child = yield* spawner.spawn(
              ChildProcess.make(
                path.join(root, "node_modules/.bin/effect-tsrs"),
                [
                  "diagnostics",
                  "--project",
                  "tsconfig.json",
                  "--strict",
                  "--type-check",
                ],
                { cwd: consumerDir }
              )
            );

            const output = yield* Stream.mkString(Stream.decodeText(child.all));

            return { output, status: yield* child.exitCode };
          });

          const mounted = yield* runCheck();
          expect(mounted.status, mounted.output).toBe(0);

          yield* fs.remove(cartridgeLink);
          yield* fs.writeFileString(
            path.join(consumerDir, "src/wiki.ts"),
            [
              'import { Effect } from "effect";',
              "",
              "export const serve = (_request: Request) =>",
              '  Effect.succeed(new Response("Private wiki removed.", { status: 503 }));',
              "",
            ].join("\n")
          );

          const removed = yield* runCheck();
          expect(removed.status, removed.output).toBe(0);

          yield* fs.writeFileString(
            path.join(consumerDir, "src/app.ts"),
            '\nimport { PrivateWiki } from "@rat-stack/private-wiki";\nexport { PrivateWiki };\n',
            { flag: "a" }
          );

          const retained = yield* runCheck();
          expect(retained.status, retained.output).toBe(1);
          expect(retained.output).toContain(
            "Cannot find module '@rat-stack/private-wiki'"
          );
        })
    );
  });
});
