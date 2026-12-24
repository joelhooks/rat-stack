import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path } from "effect";

import {
  coldEngine,
  makeCheckout,
  platformLayer,
  warmEngine,
} from "./fixtures/checkout.js";

const lineOf = (text: string, needle: string) =>
  text.slice(0, text.indexOf(needle)).split("\n").length;

it.layer(platformLayer)("pinned declarations", (test) => {
  test.effect(
    "reads effect/Effect#retry in full from the installed declaration file",
    () =>
      Effect.gen(function* readRetry() {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const checkout = yield* makeCheckout;
        const warm = yield* warmEngine({ root: checkout.root });
        const cold = yield* coldEngine({ root: checkout.root });

        const file = path.join(
          yield* fs.realPath(path.join(checkout.root, "node_modules/effect")),
          "dist/Effect.d.ts"
        );

        const installed = yield* fs.readFileString(file);
        const start = installed.indexOf("export declare const retry: {");
        const end = installed.indexOf("\n};", start) + "\n};".length;

        for (const engine of [warm, cold]) {
          const read = yield* engine.readSymbol({
            symbol: "effect/Effect#retry",
          });

          expect(read.declaration).toBe(installed.slice(start, end));
          expect(read.declaration).not.toMatch(/\.\.\. \d+ more/u);
          expect(read).toMatchObject({
            kind: "const",
            package: "effect",
            stability: "stable",
            version: "4.2.2",
          });
          expect(path.resolve(checkout.root, read.location)).toBe(
            `${file}:${lineOf(installed, "export declare const retry: {")}`
          );
        }
      })
  );

  test.effect("finds every effect module that exports a name", () =>
    Effect.gen(function* findRetry() {
      const checkout = yield* makeCheckout;
      const engine = yield* warmEngine({ root: checkout.root });

      const found = yield* engine.findSymbol({
        name: "retry",
        package: "effect",
      });

      expect(found.complete).toBe(true);
      const modules = found.matches.map(({ module }) => module);
      expect(modules).toEqual(
        expect.arrayContaining(["effect/Effect", "effect/Stream"])
      );
      expect(modules.some((module) => module.includes("/internal/"))).toBe(
        false
      );

      const absent = yield* engine.findSymbol({
        name: "retryyy",
        package: "effect",
      });

      expect(absent).toEqual({ complete: true, matches: [] });
    })
  );

  test.effect(
    "follows a re-export from a package only a workspace installs",
    () =>
      Effect.gen(function* workspacePackage() {
        const checkout = yield* makeCheckout;
        const engine = yield* warmEngine({ root: checkout.root });

        const found = yield* engine.findSymbol({
          name: "layerNet",
          package: "@effect/platform-node",
        });

        expect(found.matches).toMatchObject([
          {
            kind: "const",
            module: "@effect/platform-node/NodeSocket",
            version: "4.2.2",
          },
        ]);

        const read = yield* engine.readSymbol({
          from: "packages/app",
          symbol: "@effect/platform-node/NodeSocket#layerNet",
        });

        expect(read.declaration).toMatch(/^export declare const layerNet: /u);
        expect(read.docs).toContain("@stability unstable");
        expect(read.stability).toBe("unstable");
      })
  );

  test.effect("reads a namespace member and names what it cannot find", () =>
    Effect.gen(function* membersAndMisses() {
      const checkout = yield* makeCheckout;
      const engine = yield* warmEngine({ root: checkout.root });

      const member = yield* engine.readSymbol({
        symbol: "effect/Effect#Retry.Options",
      });

      expect(member.kind).toBe("interface");
      expect(member.declaration).toMatch(/^interface Options<E> \{/u);

      for (const [input, tag] of [
        [{ symbol: "retry" }, "InvalidSymbolName"],
        [{ symbol: "effect/Effect#retryyy" }, "SymbolNotFound"],
        [{ symbol: "effect/internal/core#exit" }, "SymbolNotFound"],
        [{ symbol: "left-pad#pad" }, "PackageNotFound"],
        [
          { from: "packages/lib", symbol: "@effect/platform-node/NodePath#x" },
          "PackageNotFound",
        ],
      ] as const) {
        const failure = yield* Effect.flip(engine.readSymbol(input));
        expect(failure._tag, JSON.stringify(input)).toBe(tag);
      }

      const unknown = yield* Effect.flip(
        engine.findSymbol({ name: "pad", package: "left-pad" })
      );

      expect(unknown._tag).toBe("PackageNotFound");
    })
  );

  test.effect(
    "does not hand the compiler an export that is not TypeScript",
    () =>
      Effect.gen(function* foreignExports() {
        const checkout = yield* makeCheckout;
        yield* checkout.write(
          "package.json",
          JSON.stringify({
            dependencies: { effect: "4.2.2", mixed: "1.0.0" },
            name: "checkout",
          })
        );
        yield* checkout.write(
          "node_modules/mixed/package.json",
          JSON.stringify({
            exports: {
              ".": "./index.js",
              "./data.json": "./data.json",
              "./engine.wasm": "./engine.wasm",
            },
            name: "mixed",
            version: "1.0.0",
          })
        );
        yield* checkout.write("node_modules/mixed/index.js", "");
        yield* checkout.write(
          "node_modules/mixed/index.d.ts",
          "export declare function pad(text: string): string;\nexport declare function pad(text: string, size: number): string;\n"
        );
        yield* checkout.write("node_modules/mixed/engine.wasm", "pad");
        yield* checkout.write("node_modules/mixed/data.json", '{"pad":1}');

        const engine = yield* warmEngine({ root: checkout.root });

        const found = yield* engine.findSymbol({
          name: "pad",
          package: "mixed",
        });

        expect(found.matches.map(({ module }) => module)).toEqual(["mixed"]);
        expect((yield* engine.status).mode).toBe("warm");

        const read = yield* engine.readSymbol({ symbol: "mixed#pad" });
        expect(read.kind).toBe("function");
        expect(read.declaration.match(/function pad/gu)).toHaveLength(2);
      })
  );
});
