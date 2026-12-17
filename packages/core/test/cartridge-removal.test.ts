import { NodeCrypto, NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Approval } from "@rat-stack/capability/approval";
import { Effect, FileSystem, Layer, Path, Ref, Schema, Stream } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { EventSink } from "../src/event-sink.js";
import { events, memoryEvents } from "../src/events-off.js";
import { getFlag, listFlags } from "../src/flag-capabilities.js";
import { FlagTarget } from "../src/flag-control.js";
import {
  flipFeatureFlag,
  recordFlagEvidence,
} from "../src/flag-write-capabilities.js";
import {
  FlagStorageError,
  Flags,
  eventFlags,
  eventsIdentityMode,
} from "../src/flags.js";

const dependencies = Schema.Record(Schema.String, Schema.String);

const readManifest = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String,
      type: Schema.String,
      imports: Schema.optionalKey(Schema.Json),
      dependencies,
      devDependencies: dependencies,
    })
  )
);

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

const linkDependency = Effect.fnUntraced(function* linkDependency(
  source: string,
  target: string,
  name: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const link = path.join(target, "node_modules", name);
  yield* fs.makeDirectory(path.dirname(link), { recursive: true });
  yield* fs.symlink(path.join(source, "node_modules", name), link);
});

const installVendor = Effect.fnUntraced(function* installVendor(
  root: string,
  cwd: string,
  vendor: Vendor
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  for (const name of ["database", "auth"]) {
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
      if (dependency !== "@rat-stack/database") {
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
    | "code-mode"
    | "crash"
    | "events"
    | "flags"
    | "observability"
    | "workshop"
    | "database",
  vendor?: Vendor
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const root = path.resolve(import.meta.dirname, "../../..");

  const authOnly = removed === "database" && vendor === undefined;
  const source = path.join(root, authOnly ? "packages/auth" : "apps/site");

  const cwd = yield* fs.makeTempDirectoryScoped({
    prefix: "cartridge-removal-",
  });

  const manifest = yield* readManifest(
    yield* fs.readFileString(path.join(source, "package.json"))
  );

  const cartridge = `@rat-stack/${removed}`;

  const retained =
    vendor === undefined
      ? Object.fromEntries(
          Object.entries(manifest.dependencies).filter(
            ([name]) => name !== cartridge
          )
        )
      : manifest.dependencies;

  const localPackages =
    vendor === undefined ? [] : ["@rat-stack/database", "@rat-stack/auth"];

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

  if (
    removed !== "database" &&
    Object.hasOwn(manifest.dependencies, cartridge)
  ) {
    const readme = yield* fs.readFileString(
      path.join(root, "packages", removed, "README.md")
    );

    const [, recipe] = readme.split("## Remove the cartridge");
    const replacement = recipe?.split("```ts")[1]?.split("```")[0];

    if (replacement === undefined) {
      return yield* Effect.die(
        `Missing TypeScript fallback in packages/${removed}/README.md`
      );
    }

    yield* fs.writeFileString(path.join(target, `${removed}.ts`), replacement);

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

  if (vendor !== undefined) {
    yield* installVendor(root, cwd, vendor);
    const foundation = path.join(target, "auth/foundation.ts");
    const original = yield* fs.readFileString(foundation);

    const selection =
      /@rat-stack\/database\/vendor\/(?:d1|hyperdrive-postgres)/gu;

    expect(original.match(selection)).toHaveLength(1);
    yield* fs.writeFileString(
      foundation,
      original.replaceAll(selection, `@rat-stack/database/vendor/${vendor}`)
    );
  }

  if (!authOnly) {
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
        /["'`](?<name>@rat-stack\/(?:code-mode|crash|events|flags|observability|workshop|database))(?:\/|["'`])/gu
      )) {
        if (match.groups?.name === cartridge) {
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
    linkDependency(source, cwd, cartridge)
  );

  return { check, restore, target };
});

const expectMissing = (output: string, file: string, specifier: string) => {
  const diagnostics = output
    .split("\n")
    .filter((line) => line.includes(`${file}(`));

  expect(diagnostics, output).toContainEqual(
    expect.stringContaining(`TS2307: Cannot find module '${specifier}'`)
  );
};

it.layer(NodeServices.layer)("cartridge removal", (test) => {
  for (const [name, specifier] of [
    ["code-mode", "@rat-stack/code-mode/site"],
    ["crash", "@rat-stack/crash/site"],
    ["observability", "@rat-stack/observability"],
    ["events", "@rat-stack/events/site"],
    ["flags", "@rat-stack/flags/kv"],
    ["workshop", "@rat-stack/workshop/cloudflare"],
  ] as const) {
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
          const { check, target } = yield* overlay("database", vendor);
          const clean = yield* check();
          expect(clean.status, clean.output).toBe(0);

          const specifier = `@rat-stack/database/vendor/${excluded}`;
          yield* fs.writeFileString(
            path.join(target, "auth/private-worker.ts"),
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

it.effect(
  "events-off serves the request without visitor cookies, background work or sink deliveries",
  () =>
    Effect.gen(function* serveWithoutCapture() {
      const { capture, recorded } = yield* memoryEvents("unused");
      const sent = yield* Ref.make(0);
      const scheduled = yield* Ref.make(0);

      const serve = HttpServerRequest.HttpServerRequest.pipe(
        Effect.map((request) => HttpServerResponse.text(request.url))
      );

      for (const identityMode of ["daily", "persistent"] as const) {
        const withEventCapture = capture({
          identityMode,
          runInBackground: (task) =>
            Ref.update(scheduled, (count) => count + 1).pipe(
              Effect.andThen(task)
            ),
        });

        const response = yield* withEventCapture(serve).pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(
              new Request("https://example.com/retained")
            )
          ),
          Effect.provideService(EventSink, {
            send: (batch) => Ref.update(sent, (count) => count + batch.length),
          }),
          Effect.map(HttpServerResponse.toWeb)
        );

        expect(response.status).toBe(200);
        expect(yield* Effect.promise(() => response.text())).toBe("/retained");
        expect(response.headers.getSetCookie()).toEqual([]);
      }

      expect(yield* events({ enabled: true, id: "removed" })).toBeUndefined();
      expect(yield* recorded).toEqual([]);
      expect(yield* Ref.get(sent)).toBe(0);
      expect(yield* Ref.get(scheduled)).toBe(0);
    })
);

const defaults = Layer.mergeAll(
  Flags.defaults(eventFlags),
  Approval.denyAll,
  NodeCrypto.layer
);

it.layer(defaults)("without the flags cartridge", (test) => {
  test.effect("lists the declared flags and returns their defaults", () =>
    Effect.gen(function* readDefaults() {
      const flags = yield* listFlags.handler({});
      expect(flags.map(({ name }) => name)).toEqual(
        eventFlags.map(({ name }) => name)
      );

      for (const flag of eventFlags) {
        expect(yield* getFlag.handler({ context: {}, name: flag.name })).toBe(
          flag.default
        );
      }
    })
  );

  test.effect("refuses flips and evidence at the unavailable ledger", () =>
    Effect.gen(function* refuseMutations() {
      const { name } = eventsIdentityMode;

      const flip = yield* Effect.flip(
        flipFeatureFlag.handler({
          authority: "agent",
          name,
          reason: "disable persistence",
          target: FlagTarget.cases.off.make({}),
        })
      );

      const evidence = yield* Effect.flip(
        recordFlagEvidence.handler({
          event: "identity-check",
          name,
          observed: 1,
          read: "visitor identity acceptance report",
          ref: "report",
          rung: "daily",
        })
      );

      for (const error of [flip, evidence]) {
        expect(error).toBeInstanceOf(FlagStorageError);
        expect(error).toMatchObject({
          flag: name,
          operation: "write",
          fallback: null,
        });
      }
    })
  );
});
