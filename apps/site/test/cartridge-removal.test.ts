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
  removableCartridges,
  siteCartridges,
} from "../../../scripts/cartridge-seams.ts";

const readTrackedSources = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({ files: Schema.Record(Schema.String, Schema.String) })
  )
);

const workspacePackageDirectory = (name: string) =>
  name === "@rat-stack/site"
    ? "apps/site"
    : (removableCartridges
        .filter((entry) => cartridgePackage(entry.name) === name)
        .map((entry) => cartridgeDirectory(entry.name))
        .at(0) ?? `packages/${name.slice("@rat-stack/".length)}`);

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

      if (directory !== "apps/site") {
        packages.add(directory);
      }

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
  app: "site" | "cli" | "web",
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
      ([name]) => app === "cli" || name !== cartridge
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

const retiredSuites = new Map<string, readonly string[]>([
  [
    "agent-front-door",
    [
      "api-refusal.test.ts",
      "code-mode-caps.test.ts",
      "interest-live/join-interest.test.ts",
      "legacy-mcp-routing.test.ts",
      "legacy-mcp-session.test.ts",
      "mcp-privacy.test.ts",
    ],
  ],
  [
    "code-mode",
    [
      "code-mode-caps.test.ts",
      "code-mode-runtime.test.ts",
      "fixtures/allowed-guest-globals.ts",
      "fixtures/code-mode-worker.ts",
    ],
  ],
  [
    "intake-live",
    [
      "fixtures/site-ticket-worker.ts",
      "interest-live/intake-applications.test.ts",
      "site-ticket-runtime.test.ts",
    ],
  ],
  ["interest", ["interest-live"]],
  ["learn-feedback", ["feedback-auth.test.ts"]],
  ["observability", ["request-incidents.test.ts", "request-log.test.ts"]],
  ["swag", ["swag.test.ts", "swag-limits.test.ts"]],
  [
    "tarpit",
    ["fixtures/tarpit-worker.ts", "tarpit-runtime.test.ts", "tarpit.test.ts"],
  ],
  [
    "workshop",
    [
      "fixtures/help-desk-protocol.ts",
      "fixtures/help-desk-worker.ts",
      "fixtures/workshop-help-worker.ts",
      "fixtures/workshop-help.ts",
      "workshop-help-desk-runtime.test.ts",
      "workshop-help-legacy-runtime.test.ts",
      "workshop-mcp-sessions.test.ts",
      "workshop-worker.test.ts",
    ],
  ],
]);

const addedSuites = new Map<string, readonly string[]>([
  ["code-mode", ["execute-http.test.ts", "agent-capabilities.test.ts"]],
  ["crash", ["worker-error-pages.test.ts"]],
  [
    "intake-live",
    [
      "interest-live/interest.test.ts",
      "interest-live/page-ticket.test.ts",
      "suggest.test.ts",
      "unsubscribe.test.ts",
    ],
  ],
  [
    "observability",
    [
      "http-privacy.test.ts",
      "worker-error-pages.test.ts",
      "worker-observability.test.ts",
    ],
  ],
  ["workshop", ["tokenmaxx-workshop.test.ts", "worker-error-pages.test.ts"]],
]);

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
    ...(addedSuites.get(removed) ?? []),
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
          ...(removed === "intake-live"
            ? []
            : ["interest-live/intake-applications.test.ts"]),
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

    const withoutAgents = removed === "agent-front-door";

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

          const web = entry.extraSeams.some((extra) =>
            extra.startsWith("apps/web/")
          )
            ? yield* copyApp(root, workspace, "web", removed, packages)
            : undefined;

          if (web !== undefined) {
            yield* fs.remove(path.join(web, "test/tracing.test.ts"), {
              force: true,
            });
          }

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
            ...(web === undefined ? ["apps/web"] : []),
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
            const { extraReplacements, replacement } = yield* readFallback(
              root,
              removed
            );

            yield* fs.writeFileString(seam, replacement);

            for (const [index, extra] of entry.extraSeams.entries()) {
              yield* fs.writeFileString(
                path.join(workspace, extra),
                extraReplacements[index] ?? ""
              );
            }
          }

          for (const suite of retiredSuites.get(removed) ?? []) {
            yield* fs.remove(path.join(site, "test", suite), {
              recursive: true,
              force: true,
            });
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

          const behavior = {
            "code-mode": `import {it} from "@effect/vitest";
            import {declareCodeSandbox} from "../src/code-mode.js";
            import "./fixtures/code-mode-removed.js";
            it.effect("removal declares no sandbox binding", () => declareCodeSandbox);`,
            crash: `import {expect, it} from "@effect/vitest";
            import {Effect} from "effect";
            import {CrashTail, crashTailConsumers} from "../src/crash.js";
            it.effect("removal declares no tail Worker and attaches no consumer", () =>
              Effect.gen(function* removedCrashTail() {
                expect(yield* CrashTail).toBeUndefined();
                expect(yield* crashTailConsumers).toEqual([]);
              })
            );`,
            "intake-live": 'import "./fixtures/intake-live-removed.js";',
            observability: `import {expect, it} from "@effect/vitest";
            import {Effect, References} from "effect";
            import {privateTelemetry} from "../src/observability.js";
            import "./fixtures/observability-removed.js";
            it.effect("removal turns the tracer off without a telemetry Worker", () =>
              Effect.gen(function* removedTelemetry() {
                expect(yield* References.TracerEnabled).toBe(false);
              }).pipe(Effect.provide(privateTelemetry))
            );`,
            workshop: `import {expect, it} from "@effect/vitest";
            import {Effect, Layer} from "effect";
            import {HttpRouter} from "effect/http";
            import {mischiefRoutes} from "../src/app.js";
            import workshop from "../src/workshop.js";
            import {TestSandbox} from "./test-sandbox.js";
            it.effect("removal declares no Worker and keeps the public workshop pages", () =>
              Effect.gen(function* removedWorkshop() {
                expect(yield* workshop).toBeUndefined();
                const {dispose, handler} = HttpRouter.toWebHandler(
                  mischiefRoutes().pipe(Layer.provide(TestSandbox)),
                  {disableLogger: true}
                );
                yield* Effect.addFinalizer(() => Effect.promise(dispose));
                for (const page of ["/tokenmaxx", "/tokenmaxx/schedule", "/tokenmaxx/prep"]) {
                  const response = yield* Effect.promise(() =>
                    handler(new Request("https://ratstack.sh" + page, {headers: {accept: "text/markdown"}}))
                  );
                  expect(response.status, page).toBe(200);
                }
              }).pipe(Effect.scoped)
            );`,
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
            tarpit: `import {expect, it} from "@effect/vitest";
            import {Effect} from "effect";
            import {siteTarpit} from "../src/tarpit.js";
            it.effect("removal hands back the site's own app and declares nothing", () =>
              Effect.gen(function* removedTarpit() {
                const app = Effect.succeed("site");
                const protect = yield* siteTarpit;
                expect(protect(app)).toBe(app);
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
            run(cwd, path.join(root, "node_modules/.bin/effect-tsgo"), [
              "tsrs",
              "--noEmit",
              "-p",
              "tsconfig.json",
            ]);

          for (const cwd of [site, cli, ...(web === undefined ? [] : [web])]) {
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

          yield* fs.writeFileString(
            withoutAgents
              ? path.join(site, "src/retained.ts")
              : path.join(site, "test/retained.ts"),
            `export * from "${specifier}";\n`
          );
          const planted = yield* check(site);
          expect(planted.status, planted.output).not.toBe(0);
          expect(planted.output).toContain(
            `retained.ts(1,15): error TS2307: Cannot find module '${specifier}'`
          );
        }),
      { concurrent: true, timeout: 120_000 }
    );
  }
});
