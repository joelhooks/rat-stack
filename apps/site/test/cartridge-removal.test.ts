import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  linkDependency,
  readFallback,
  readManifest,
} from "../../../packages/core/test/fixtures/removal.js";
import {
  cartridgeDirectory,
  cartridgePackage,
  siteCartridges,
} from "../../../scripts/cartridge-seams.ts";

const readTrackedSources = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({ files: Schema.Record(Schema.String, Schema.String) })
  )
);

const workspacePackageDirectory = (name: string) => {
  if (name === "@rat-stack/catalog-server") {
    return "apps/catalog";
  }

  if (name === "@rat-stack/swag-server") {
    return "apps/swag";
  }

  return `packages/${name.slice("@rat-stack/".length)}`;
};

const linkModules = Effect.fnUntraced(function* linkModules(
  workspace: string,
  source: string,
  target: string,
  retained: readonly string[],
  removed: string,
  packages: Set<string>
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.join(target, "node_modules/@rat-stack"), {
    recursive: true,
  });

  for (const name of retained) {
    if (name.startsWith("@rat-stack/")) {
      expect(name).not.toBe(cartridgePackage(removed));

      const directory = workspacePackageDirectory(name);

      packages.add(directory);
      yield* fs.symlink(
        path.join(workspace, directory),
        path.join(target, "node_modules", name)
      );
    } else {
      yield* linkDependency(source, target, name);
    }
  }
});

const copyApp = Effect.fnUntraced(function* copyApp(
  root: string,
  workspace: string,
  app: "site" | "cli",
  removed: string,
  packages: Set<string>
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const source = path.join(root, "apps", app);
  const target = path.join(workspace, "apps", app);
  yield* fs.makeDirectory(target, { recursive: true });

  const manifest = yield* readManifest(
    yield* fs.readFileString(path.join(source, "package.json"))
  );

  const cartridge = cartridgePackage(removed);

  const dependencies = Object.fromEntries(
    Object.entries(manifest.dependencies).filter(
      ([name]) => app !== "site" || name !== cartridge
    )
  );

  const devDependencies = { ...manifest.devDependencies };

  if (app === "site" && removed === "learn-feedback") {
    delete devDependencies["@rat-stack/auth"];
  }

  const retained = Object.keys({ ...dependencies, ...devDependencies });

  expect(retained).not.toContain(cartridge);
  yield* fs.writeFileString(
    path.join(target, "package.json"),
    JSON.stringify({ ...manifest, dependencies, devDependencies })
  );
  yield* linkModules(workspace, source, target, retained, removed, packages);

  for (const name of yield* fs.readDirectory(source)) {
    if (
      ["src", "test", "scripts"].includes(name) ||
      name.endsWith(".ts") ||
      name.startsWith("tsconfig")
    ) {
      yield* fs.copy(path.join(source, name), path.join(target, name));
    }
  }

  return target;
});

const run = Effect.fnUntraced(function* run(
  cwd: string,
  command: string,
  args: readonly string[]
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const handle = yield* spawner.spawn(
    ChildProcess.make(command, args, { cwd })
  );

  const output = yield* Stream.mkString(Stream.decodeText(handle.all));

  return { output, status: yield* handle.exitCode };
});

const remainingSuites = (removed: string) => {
  if (removed === "agent-front-door") {
    return [
      "http-privacy.test.ts",
      "workshop-mcp-sessions.test.ts",
      "swag-limits.test.ts",
      "worker-events.test.ts",
      "interest-live/intake-applications.test.ts",
    ];
  }

  return [
    "worker-events.test.ts",
    "mcp-privacy.test.ts",
    ...(removed === "catalog"
      ? [
          "agent-feedback.test.ts",
          "suggest.test.ts",
          "rate-limits.test.ts",
          "feedback-auth.test.ts",
          "worker-runtime-init.test.ts",
        ]
      : []),
    ...(removed === "learn-feedback"
      ? ["agent-feedback.test.ts", "learn-feedback-off.test.ts"]
      : []),
    ...(removed === "interest"
      ? [
          "unsubscribe.test.ts",
          "suggest.test.ts",
          "agent-feedback.test.ts",
          "rate-limits.test.ts",
        ]
      : [
          "interest-live/join-interest.test.ts",
          "interest-live/intake-applications.test.ts",
        ]),
    ...(removed === "swag"
      ? [
          "swag-offline.test.ts",
          "rate-limits.test.ts",
          "agent-feedback.test.ts",
          "suggest.test.ts",
        ]
      : ["swag.test.ts", "swag-limits.test.ts", "swag-offline.test.ts"]),
  ];
};

it.layer(NodeServices.layer)("installed application removal", (test) => {
  for (const entry of siteCartridges) {
    const removed = entry.name;

    if (
      removed !== "catalog" &&
      removed !== "events" &&
      removed !== "flags" &&
      removed !== "agent-front-door" &&
      removed !== "interest" &&
      removed !== "learn-feedback" &&
      removed !== "swag"
    ) {
      continue;
    }

    const withoutAgents = removed === "agent-front-door";
    const withoutSwag = removed === "swag";

    const plantInSite =
      withoutAgents ||
      withoutSwag ||
      removed === "interest" ||
      removed === "catalog";

    test.effect(
      `site and CLI work without ${removed}, including test fixtures`,
      () =>
        Effect.gen(function* verifyRemoval() {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = path.resolve(import.meta.dirname, "../../..");

          const snapshot = yield* readTrackedSources(
            yield* fs.readFileString(
              path.join(root, ".brain/data/git-snapshot.json")
            )
          );

          const removedPath = cartridgeDirectory(removed);

          const contentDependencies = Object.keys(snapshot.files).filter(
            (file) => file.startsWith(`${removedPath}/`)
          );

          expect(
            contentDependencies,
            "The content build reads these files even for pinned snippets"
          ).toEqual([]);

          const workspace = yield* fs.makeTempDirectoryScoped({
            prefix: "removed-apps-",
          });

          const packages = new Set<string>();

          const site = yield* copyApp(
            root,
            workspace,
            "site",
            removed,
            packages
          );

          const cli = yield* copyApp(root, workspace, "cli", removed, packages);
          yield* fs.makeDirectory(path.join(workspace, "packages"));

          for (const name of packages) {
            const source = path.join(root, name);
            const target = path.join(workspace, name);
            yield* fs.makeDirectory(target);

            for (const file of [
              "src",
              "test",
              "package.json",
              "dist",
              "vectors",
            ]) {
              const from = path.join(source, file);
              const to = path.join(target, file);

              if (yield* fs.exists(from)) {
                yield* file === "src"
                  ? fs.copy(from, to)
                  : fs.symlink(from, to);
              }
            }

            const manifest = yield* readManifest(
              yield* fs.readFileString(path.join(source, "package.json"))
            );

            yield* linkModules(
              workspace,
              source,
              target,
              Object.keys({
                ...manifest.dependencies,
                ...manifest.devDependencies,
              }),
              removed,
              packages
            );
          }

          yield* linkDependency(root, workspace, "effect");
          yield* linkDependency(root, workspace, "@effect/platform-node");

          for (const name of [
            "apps/web",
            "scripts",
            ".brain",
            "tsconfig.base.json",
            "package.json",
          ]) {
            yield* fs.symlink(
              path.join(root, name),
              path.join(workspace, name)
            );
          }

          const seam = path.join(workspace, entry.seam);
          expect(yield* fs.exists(path.join(workspace, removedPath))).toBe(
            false
          );

          if (yield* fs.exists(path.join(root, removedPath))) {
            const { replacement } = yield* readFallback(root, removed);
            yield* fs.writeFileString(seam, replacement);
          }

          if (withoutSwag) {
            for (const suite of ["swag", "swag-limits"]) {
              yield* fs.remove(path.join(site, "test", `${suite}.test.ts`), {
                force: true,
              });
            }
          }

          if (removed === "catalog") {
            for (const directory of [
              "apps/catalog",
              "packages/catalog",
              "apps/site/node_modules/@rat-stack/catalog-server",
            ]) {
              expect(yield* fs.exists(path.join(workspace, directory))).toBe(
                false
              );
            }
          }

          if (withoutAgents) {
            expect(
              yield* fs.exists(path.join(workspace, "packages", removed))
            ).toBe(false);

            for (const suite of [
              "api-refusal",
              "code-mode-caps",
              "interest-live/join-interest",
              "legacy-mcp-routing",
              "legacy-mcp-session",
              "mcp-privacy",
            ]) {
              yield* fs.remove(path.join(site, "test", `${suite}.test.ts`), {
                force: true,
              });
            }
          }

          if (removed === "interest") {
            yield* fs.remove(path.join(site, "test/interest-live"), {
              recursive: true,
              force: true,
            });
          }

          if (removed === "learn-feedback") {
            yield* fs.remove(path.join(site, "test/feedback-auth.test.ts"), {
              force: true,
            });
            expect(
              yield* fs.exists(path.join(workspace, "packages/learn-feedback"))
            ).toBe(false);
          }

          const behavior = {
            catalog: 'import "./fixtures/catalog-removed.js";',
            swag: `import {expect, it} from "@effect/vitest";
            import {Effect, Option} from "effect";
            import {siteSwag, declareSwagLimit} from "../src/swag.js";
            import {rateLimitNamespaceIds} from "../src/rate-limits.js";
            it.effect("removal leaves the shared IP limiter and omits intake", () =>
              Effect.gen(function* removedSwag() {
                yield* declareSwagLimit;
                expect(rateLimitNamespaceIds("prod").INTEREST_PER_IP).toBe(1004);
                expect(Option.isNone(yield* siteSwag({}, () => Effect.die("unexpected intake")))).toBe(true);
              })
            );`,
            "agent-front-door": 'import "./fixtures/agent-front-door-off.js";',
            interest: 'import "./fixtures/interest-removed.js";',
            events: `import * as adapter from "../src/events.js";
            import {verifyEventsOff} from "../../../packages/core/test/fixtures/removal-behavior.js";
            verifyEventsOff(adapter);`,
            flags: `import {flagsLayer,liveFlagsLayer} from "../src/flags.js";
            import {verifyFlagDefaults} from "../../../packages/core/test/fixtures/removal-behavior.js";
            verifyFlagDefaults("config fallback", flagsLayer);
            verifyFlagDefaults("live fallback", liveFlagsLayer);`,
            "learn-feedback": `import {expect, it} from "@effect/vitest";
            import {Effect, Option} from "effect";
            import {feedbackInfrastructure, feedbackAuthEntry} from "../src/learn-feedback.js";
            it.effect("removal supplies no sign-in or private Worker", () =>
              Effect.gen(function* removedAccess() {
                expect(Option.isNone(yield* feedbackInfrastructure)).toBe(true);
                expect(feedbackAuthEntry).toBeUndefined();
              })
            );`,
          }[removed];

          yield* fs.writeFileString(
            path.join(site, "test/removed.test.ts"),
            behavior
          );

          const check = (cwd: string) =>
            run(cwd, path.join(root, "node_modules/.bin/effect-tsrs"), [
              "diagnostics",
              "--project",
              "tsconfig.json",
              "--strict",
              "--type-check",
            ]);

          for (const cwd of [site, cli]) {
            const clean = yield* check(cwd);
            expect(clean.status, clean.output).toBe(0);
          }

          yield* fs.makeDirectory(path.join(site, "dist"));
          yield* fs.symlink(
            path.join(root, "apps/site/dist/content"),
            path.join(site, "dist/content")
          );

          const tests = yield* run(
            site,
            path.join(root, "apps/site/node_modules/.bin/vitest"),
            [
              "run",
              "--no-isolate",
              "removed.test.ts",
              ...remainingSuites(removed),
            ]
          );

          expect(tests.status, tests.output).toBe(0);

          const routes = yield* run(
            cli,
            path.join(root, "apps/cli/node_modules/.bin/vitest"),
            ["run", "serve.test.ts"]
          );

          expect(routes.status, routes.output).toBe(0);

          const { specifier } = entry;

          const recipient = plantInSite ? site : cli;

          yield* fs.writeFileString(
            withoutAgents
              ? path.join(site, "src/retained.ts")
              : path.join(recipient, "test/retained.ts"),
            `export * from "${specifier}";\n`
          );
          const planted = yield* check(recipient);
          expect(planted.status, planted.output).toBe(1);
          expect(planted.output).toContain(
            `retained.ts(1,15): error TS2307: Cannot find module '${specifier}'`
          );
        }),
      120_000
    );
  }
});
