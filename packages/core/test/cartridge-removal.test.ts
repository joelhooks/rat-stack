import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import * as eventsOff from "@rat-stack/core/events-off";
import { Flags, eventFlags } from "@rat-stack/core/flags";
import { Effect, FileSystem, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  cartridgeDirectory,
  cartridgePackage,
  cliCartridges,
  foundationCartridges,
  hostCartridges,
  infraCartridges,
  removableCartridges,
  siteCartridges,
  unmountedCartridges,
} from "../../../scripts/cartridge-seams.ts";
import {
  verifyEventsOff,
  verifyFlagDefaults,
} from "./fixtures/removal-behavior.js";
import {
  linkDependency,
  readFallback,
  readManifest,
} from "./fixtures/removal.js";

const generatedAssets = {
  "bundled-content": `
    export const agentPointerMarkdown: string, authMarkdown: string, noVerifyMarkdown: string,
      originToken: string, staticAssetGeneration: string, staticContentVersion: string,
      tokenmaxxDocumentHtml: string, tokenmaxxMarkdown: string;
    export const tubeRoutes: readonly { readonly id: string; readonly slug: string; readonly page: true }[];
    export const errorPageTemplates: {
      actionsHtml: string; actionsMarkdown: string; documentHtml: string; markdown: string;
      noVerifyDetails: { html: string; markdown: string };
      suggestionHtml: string; suggestionMarkdown: string;
    };
  `,
  "interest-pages": `
    export const unsubscribeDocumentHtml: string, interestResultDocumentHtml: string,
      interestConfirmDocumentHtml: string;
  `,
  "rat-icons":
    "export const appleTouchIconPngBase64: string, faviconIcoBase64: string, ratSvg: string;",
};

type Vendor = "d1" | "hyperdrive-postgres";

const installVendor = Effect.fnUntraced(function* installVendor(
  root: string,
  cwd: string,
  vendor: Vendor
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  for (const name of ["database", "auth", "learn-feedback"]) {
    const source = path.join(root, "packages", name);
    const target = path.join(cwd, "packages", name);
    yield* fs.makeDirectory(target, { recursive: true });
    yield* fs.symlink(target, path.join(cwd, "node_modules/@rat-stack", name));
    yield* fs.copyFile(
      path.join(source, "package.json"),
      path.join(target, "package.json")
    );
    yield* fs.copy(path.join(source, "src"), path.join(target, "src"));

    const manifest = yield* readManifest(
      yield* fs.readFileString(path.join(source, "package.json"))
    );

    for (const dependency of Object.keys({
      ...manifest.dependencies,
      ...manifest.devDependencies,
    })) {
      if (
        dependency !== "@rat-stack/database" &&
        dependency !== "@rat-stack/auth"
      ) {
        yield* linkDependency(source, target, dependency);
      }
    }
  }

  const unavailable =
    vendor === "d1"
      ? [
          "database/src/hyperdrive-postgres.ts",
          "database/src/postgres-run-log.ts",
          "database/src/postgres-migrations.ts",
          "database/src/schema/postgres.ts",
        ]
      : [
          "database/src/d1.ts",
          "database/src/d1-vendor.ts",
          "database/src/run-log-vendor.ts",
          "database/src/schema/d1.ts",
          "auth/src/d1-auth.ts",
        ];

  for (const file of unavailable) {
    yield* fs.remove(path.join(cwd, "packages", file));
  }
});

const overlay = Effect.fnUntraced(function* overlay(
  removed:
    | (typeof siteCartridges)[number]["name"]
    | (typeof cliCartridges)[number]["name"]
    | "database"
    | "unmounted",
  vendor?: Vendor,
  consumer: "site" | "cli" = "site"
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const root = path.resolve(import.meta.dirname, "../../..");

  const authOnly = removed === "database" && vendor === undefined;

  const source = path.join(
    root,
    authOnly ? "packages/auth" : `apps/${consumer}`
  );

  const cwd = yield* fs.makeTempDirectoryScoped({
    prefix: "cartridge-removal-",
  });

  const manifest = yield* readManifest(
    yield* fs.readFileString(path.join(source, "package.json"))
  );

  const absent = new Set(
    removed === "unmounted"
      ? unmountedCartridges.map(({ name }) => cartridgePackage(name))
      : [cartridgePackage(removed)]
  );

  const retained =
    vendor === undefined
      ? Object.fromEntries(
          Object.entries(manifest.dependencies).filter(
            ([name]) => !absent.has(name)
          )
        )
      : manifest.dependencies;

  const localPackages =
    vendor === undefined
      ? []
      : ["@rat-stack/database", "@rat-stack/auth", "@rat-stack/learn-feedback"];

  yield* fs.writeFileString(
    path.join(cwd, "package.json"),
    JSON.stringify({ ...manifest, dependencies: retained })
  );
  yield* fs.writeFileString(
    path.join(cwd, "tsconfig.json"),
    JSON.stringify({
      extends: path.join(source, "tsconfig.json"),
      include: ["src/**/*.ts"],
    })
  );

  for (const name of Object.keys({
    ...retained,
    ...manifest.devDependencies,
  })) {
    if (!localPackages.includes(name)) {
      yield* linkDependency(source, cwd, name);
    }
  }

  const src = path.join(source, "src");
  const files = yield* fs.readDirectory(src, { recursive: true });

  const sources = files.filter(
    (file) => file.endsWith(".ts") && !file.endsWith(".generated.ts")
  );

  const target = path.join(cwd, "src");

  for (const file of sources) {
    const destination = path.join(target, file);
    yield* fs.makeDirectory(path.dirname(destination), { recursive: true });
    yield* fs.copyFile(path.join(src, file), destination);
  }

  const seam = [...siteCartridges, ...cliCartridges].find(
    (entry) => entry.name === removed
  );

  if (
    seam !== undefined &&
    Object.hasOwn(manifest.dependencies, cartridgePackage(removed))
  ) {
    const { readme, replacement } = yield* readFallback(root, removed);

    yield* fs.writeFileString(
      path.join(cwd, "src", path.basename(seam.seam)),
      replacement
    );

    if (removed === "events") {
      const lines = readme.toLowerCase().split("\n");

      for (const [state, policy] of [
        ["disabled", /installed/u],
        ["removed", /retain/u],
        ["destroyed", /delet.*verif/u],
      ] as const) {
        const disposition = lines.find((line) =>
          line.startsWith(`- **${state}`)
        );

        expect(disposition, state).toMatch(policy);

        for (const resource of ["bucket", "stream", "salt"]) {
          expect(disposition, state).toContain(resource);
        }
      }
    }
  }

  const feedback = path.join(cwd, "packages/learn-feedback/src");

  if (vendor !== undefined) {
    yield* installVendor(root, cwd, vendor);
    const foundation = path.join(feedback, "foundation.ts");
    const original = yield* fs.readFileString(foundation);

    const selection =
      /@rat-stack\/database\/vendor\/(?:d1|hyperdrive-postgres)/gu;

    expect(original.match(selection)).toHaveLength(1);
    yield* fs.writeFileString(
      foundation,
      original.replaceAll(selection, `@rat-stack/database/vendor/${vendor}`)
    );
  }

  if (!authOnly && consumer === "site") {
    for (const [name, types] of Object.entries(generatedAssets)) {
      yield* fs.writeFileString(
        path.join(cwd, "src", `${name}.generated.d.ts`),
        types
      );
    }
  }

  const check = Effect.fnUntraced(function* check() {
    const imports: string[] = [];

    for (const file of sources) {
      const text = yield* fs.readFileString(path.join(target, file));

      for (const match of text.matchAll(
        /["'`](?<name>@rat-stack\/[a-z0-9-]+)(?:\/|["'`])/gu
      )) {
        if (absent.has(match.groups?.name ?? "")) {
          imports.push(file);
          break;
        }
      }
    }

    const handle = yield* spawner.spawn(
      ChildProcess.make(
        path.join(root, "node_modules/.bin/effect-tsrs"),
        [
          "diagnostics",
          "--project",
          "tsconfig.json",
          "--strict",
          "--type-check",
        ],
        { cwd }
      )
    );

    const output = yield* Stream.mkString(Stream.decodeText(handle.all));

    return { imports, output, status: yield* handle.exitCode };
  });

  const restore = Effect.andThen(
    fs.copyFile(
      path.join(source, "package.json"),
      path.join(cwd, "package.json")
    ),
    linkDependency(source, cwd, cartridgePackage("database"))
  );

  return { check, feedback, restore, target };
});

const readWorkspace = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      dependencies: Schema.optionalKey(
        Schema.Record(Schema.String, Schema.String)
      ),
      devDependencies: Schema.optionalKey(
        Schema.Record(Schema.String, Schema.String)
      ),
      ratStack: Schema.optionalKey(
        Schema.Struct({ cartridge: Schema.optionalKey(Schema.Json) })
      ),
    })
  )
);

const workspaceOf = (file: string) => file.split("/").slice(0, 2).join("/");

const expectMissing = (output: string, file: string, specifier: string) => {
  const diagnostics = output
    .split("\n")
    .filter((line) => line.includes(`${file}(`));

  expect(diagnostics, output).toContainEqual(
    expect.stringContaining(`TS2307: Cannot find module '${specifier}'`)
  );
};

it.layer(NodeServices.layer)("cartridge removal", (test) => {
  for (const { name, specifier } of siteCartridges) {
    test.effect(
      `the site typechecks without ${name} and rejects a retained import`,
      () =>
        Effect.gen(function* checkRemovedSite() {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { check, target } = yield* overlay(name);
          const clean = yield* check();
          expect(clean.imports).toEqual([]);
          expect(clean.status, clean.output).toBe(0);

          yield* fs.writeFileString(
            path.join(target, "worker.ts"),
            `\nimport * as retainedAdapter from "${specifier}";\nexport { retainedAdapter };\n`,
            { flag: "a" }
          );
          const planted = yield* check();
          expect(planted.imports).toEqual(["worker.ts"]);
          expect(planted.status, planted.output).toBe(1);
          expectMissing(planted.output, "worker.ts", specifier);
        })
    );
  }

  for (const { name, specifier } of cliCartridges) {
    test.effect(
      `the CLI typechecks without ${name} and rejects a retained import`,
      () =>
        Effect.gen(function* checkRemovedCli() {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { check, target } = yield* overlay(name, undefined, "cli");
          const clean = yield* check();
          expect(clean.imports).toEqual([]);
          expect(clean.status, clean.output).toBe(0);

          yield* fs.writeFileString(
            path.join(target, "command.ts"),
            `\nexport * as retainedAdapter from "${specifier}";\n`,
            { flag: "a" }
          );
          const planted = yield* check();
          expect(planted.imports).toEqual(["command.ts"]);
          expect(planted.status, planted.output).toBe(1);
          expectMissing(planted.output, "command.ts", specifier);
        })
    );
  }

  for (const { name, fallback, specifier } of hostCartridges) {
    test.effect(`a host can keep its tick command without ${name}`, () =>
      Effect.gen(function* checkHostFallback() {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const root = path.resolve(import.meta.dirname, "../../..");

        const cwd = yield* fs.makeTempDirectoryScoped({
          prefix: "host-cartridge-removal-",
        });

        yield* linkDependency(path.join(root, "packages/core"), cwd, "effect");
        yield* fs.writeFileString(
          path.join(cwd, "package.json"),
          JSON.stringify({ type: "module" })
        );
        yield* fs.copyFile(
          path.join(root, fallback),
          path.join(cwd, "mailwatch.ts")
        );
        const timer = path.join(cwd, "timer.ts");
        yield* fs.writeFileString(
          timer,
          'import { runMailwatch } from "./mailwatch.js";\nexport const tick = runMailwatch(["tick"]);\n'
        );

        const checkHost = Effect.fnUntraced(function* checkHost() {
          const handle = yield* spawner.spawn(
            ChildProcess.make(
              path.join(root, "node_modules/.bin/tsrs"),
              [
                "--noEmit",
                "--strict",
                "--module",
                "NodeNext",
                "--target",
                "ES2024",
                "--skipLibCheck",
                "timer.ts",
              ],
              { cwd }
            )
          );

          const output = yield* Stream.mkString(Stream.decodeText(handle.all));

          return { output, status: yield* handle.exitCode };
        });

        const clean = yield* checkHost();
        expect(clean.status, clean.output).toBe(0);
        yield* fs.writeFileString(
          timer,
          `export { runMailwatch } from "${specifier}";\n`
        );
        const planted = yield* checkHost();
        expect(planted.status, planted.output).not.toBe(0);
        expectMissing(planted.output, "timer.ts", specifier);
      })
    );
  }

  for (const [consumer, probe] of [
    ["site", "worker.ts"],
    ["cli", "command.ts"],
  ] as const) {
    test.effect(
      `the ${consumer} never imports an unmounted cartridge and rejects each one`,
      () =>
        Effect.gen(function* checkUnmounted() {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;

          const { check, target } = yield* overlay(
            "unmounted",
            undefined,
            consumer
          );

          const clean = yield* check();
          expect(clean.imports).toEqual([]);
          expect(clean.status, clean.output).toBe(0);

          yield* fs.writeFileString(
            path.join(target, probe),
            unmountedCartridges
              .map(
                ({ specifier }, index) =>
                  `\nexport * as retained${index} from "${specifier}";\n`
              )
              .join(""),
            { flag: "a" }
          );

          const planted = yield* check();
          expect(planted.imports).toEqual([probe]);
          expect(planted.status, planted.output).toBe(1);

          for (const { specifier } of unmountedCartridges) {
            expectMissing(planted.output, probe, specifier);
          }
        })
    );
  }

  test.effect(
    "every cartridge is registered and only its registered hosts depend on it",
    () =>
      Effect.gen(function* checkRemovalRadius() {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = path.resolve(import.meta.dirname, "../../..");
        const dependents = new Map<string, string[]>();
        const declared: string[] = [];

        for (const parent of ["apps", "packages"]) {
          for (const directory of yield* fs.readDirectory(
            path.join(root, parent)
          )) {
            const workspace = `${parent}/${directory}`;
            const file = path.join(root, workspace, "package.json");

            if (!(yield* fs.exists(file))) {
              continue;
            }

            const manifest = yield* readWorkspace(
              yield* fs.readFileString(file)
            );

            if (manifest.ratStack?.cartridge !== undefined) {
              declared.push(directory);
            }

            for (const name of Object.keys({
              ...manifest.dependencies,
              ...manifest.devDependencies,
            })) {
              dependents.set(name, [
                ...(dependents.get(name) ?? []),
                workspace,
              ]);
            }
          }
        }

        const registered = new Set<string>([
          ...removableCartridges.map(({ name }) => name),
          ...foundationCartridges,
        ]);

        expect(declared.filter((name) => !registered.has(name))).toEqual([]);

        const hosts = [
          ...[...siteCartridges, ...infraCartridges, ...cliCartridges].map(
            ({ extraSeams, name, seam }) => ({
              allowed: [seam, ...extraSeams].map(workspaceOf),
              name,
            })
          ),
          ...unmountedCartridges.map(({ dependents: allowed, name }) => ({
            allowed,
            name,
          })),
        ];

        for (const { allowed, name } of hosts) {
          if (yield* fs.exists(path.join(root, cartridgeDirectory(name)))) {
            expect(
              dependents.get(cartridgePackage(name))?.toSorted() ?? [],
              name
            ).toEqual(allowed);
          }
        }
      })
  );

  for (const [vendor, excluded] of [
    ["d1", "hyperdrive-postgres"],
    ["hyperdrive-postgres", "d1"],
  ] as const) {
    test.effect(
      `the site selects ${vendor} without importing ${excluded}`,
      () =>
        Effect.gen(function* checkVendorSwap() {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;

          if (
            !(yield* fs.exists(
              path.resolve(
                import.meta.dirname,
                "../../learn-feedback/package.json"
              )
            ))
          ) {
            return;
          }

          const { check, feedback } = yield* overlay("database", vendor);
          const clean = yield* check();
          expect(clean.status, clean.output).toBe(0);

          const specifier = `@rat-stack/database/vendor/${excluded}`;
          yield* fs.writeFileString(
            path.join(feedback, "private-worker.ts"),
            `\nexport { databaseVendor as leakedVendor } from "${specifier}";\n`,
            { flag: "a" }
          );

          const planted = yield* check();
          expect(planted.status, planted.output).toBe(1);
          expectMissing(planted.output, "private-worker.ts", specifier);
        })
    );
  }

  test.effect(
    "retaining database-backed auth requires the database vendor",
    () =>
      Effect.gen(function* checkDatabaseDependency() {
        const { check, restore } = yield* overlay("database");
        const result = yield* check();
        expect(result.status, result.output).toBe(1);

        expectMissing(result.output, "auth.ts", "@rat-stack/database");

        yield* restore;
        const restored = yield* check();
        expect(restored.status, restored.output).toBe(0);
      })
  );
});

verifyEventsOff(eventsOff);

verifyFlagDefaults("without the flags cartridge", Flags.defaults(eventFlags));
