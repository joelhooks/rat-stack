import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { makeRulesOnlyRouter } from "../src/off.js";
import { makeBaseEvent, syntheticRouterSpec } from "./fixture.js";

const repoRoot = Path.Path.pipe(
  Effect.map((path) => path.resolve(import.meta.dirname, "../../.."))
);

describe("L6 cartridge push-in, off seam, and pull-out removal proof", () => {
  it.effect(
    "off seam runs deterministic rules-only routing with zero Judge or admission dependencies",
    () =>
      Effect.gen(function* verifyOffSeam() {
        const offRouter = makeRulesOnlyRouter(syntheticRouterSpec);

        const urgent = yield* offRouter.route(
          makeBaseEvent({
            facts: { activeHarm: true, needsOwner: true },
            sourceRevision: "off-1",
          })
        );

        expect(urgent.action).toBe("now");
        expect(urgent.receipt.judgeStatus).toBe("skipped-rules-only");
        expect(urgent.receipt.rawJudge).toBeNull();

        const resolved = yield* offRouter.route(
          makeBaseEvent({
            facts: { resolved: true },
            sourceRevision: "off-2",
          })
        );

        expect(resolved.action).toBe("silent");
        expect(resolved.receipt.judgeStatus).toBe("skipped-singleton");
      })
  );

  it.layer(NodeServices.layer)("disposable consumer removal", (test) => {
    test.effect(
      "mounts in one seam, removes cleanly via README recipe, and rejects a retained import",
      () =>
        Effect.gen(function* verifyRemoval() {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          const root = yield* repoRoot;

          const readme = yield* fs.readFileString(
            path.join(root, "packages/judge-router/README.md")
          );

          expect(readme).toContain("## Remove the cartridge");
          expect(readme).toContain("@rat-stack/judge-router/off");
          expect(readme).toContain("- **Disabled**:");
          expect(readme).toContain("- **Removed**:");
          expect(readme).toContain("- **Destroyed**:");

          const consumerDir = yield* fs.makeTempDirectoryScoped({
            prefix: "judge-router-removal-",
          });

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
            "node_modules/@rat-stack/judge-router"
          );

          yield* fs.symlink(
            path.join(root, "packages/judge-router"),
            cartridgeLink
          );

          yield* fs.writeFileString(
            path.join(consumerDir, "package.json"),
            JSON.stringify({
              dependencies: {
                "@rat-stack/capability": "workspace:*",
                "@rat-stack/judge-router": "workspace:*",
                effect: "4.2.0",
              },
              name: "judge-router-consumer-fixture",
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
            path.join(consumerDir, "src/domain.ts"),
            [
              'import { Schema } from "effect";',
              "",
              "export const StateSchema = Schema.Struct({",
              "  urgent: Schema.Boolean,",
              "});",
              "",
              "export type State = typeof StateSchema.Type;",
              'export type Tier = "now" | "check_in";',
              "",
              "export const computeMenu = (state: State) => ({",
              '  allowed: (state.urgent ? ["now"] : ["now", "check_in"]) as readonly [Tier, ...Tier[]],',
              '  contextRevision: "ctx-1",',
              "  occurredAt: null,",
              "  seq: null,",
              '  sourceRevision: "src-1",',
              "  state,",
              "});",
              "",
              "export const rules = (state: State) => ({",
              '  action: (state.urgent ? "now" : "check_in") as Tier,',
              '  reason: state.urgent ? "urgent" : "default",',
              "});",
              "",
            ].join("\n")
          );

          yield* fs.writeFileString(
            path.join(consumerDir, "src/judge-router.ts"),
            [
              'import { makeRulesOnlyRouter } from "@rat-stack/judge-router/off";',
              'import { StateSchema, computeMenu, rules } from "./domain.js";',
              'import type { State, Tier } from "./domain.js";',
              "",
              "const router = makeRulesOnlyRouter<State, State, Tier>({",
              '  actions: ["now", "check_in"],',
              "  computeMenu,",
              "  confidencePolicy: {",
              "    minMargin: 0.2,",
              "    minProbability: 0.4,",
              "    onUncertain: (decision) => decision.action,",
              "  },",
              '  name: "consumer-fixture",',
              '  questionKey: "tier",',
              "  questions: {",
              "    build: () => ({",
              '      ask: "Choose tier",',
              '      options: { check_in: "Queue", now: "Interrupt" },',
              '      type: "choice",',
              "    }),",
              '    version: "v1",',
              "  },",
              "  rules,",
              "  stateSchema: StateSchema,",
              "});",
              "",
              "export const routeEvent = (state: State) => router.route(state);",
              "",
            ].join("\n")
          );

          yield* fs.writeFileString(
            path.join(consumerDir, "src/app.ts"),
            [
              'import { routeEvent } from "./judge-router.js";',
              'import type { State } from "./domain.js";',
              "",
              "export const dispatch = (state: State) => routeEvent(state);",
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
            path.join(consumerDir, "src/judge-router.ts"),
            [
              'import { Effect } from "effect";',
              'import { computeMenu, rules } from "./domain.js";',
              'import type { State } from "./domain.js";',
              "",
              "export const routeEvent = (state: State) =>",
              "  Effect.sync(() => {",
              "    const menu = computeMenu(state);",
              "    return {",
              "      action:",
              "        menu.allowed.length === 1",
              "          ? menu.allowed[0]",
              "          : rules(menu.state).action,",
              "    };",
              "  });",
              "",
            ].join("\n")
          );

          const removed = yield* runCheck();
          expect(removed.status, removed.output).toBe(0);

          yield* fs.writeFileString(
            path.join(consumerDir, "src/app.ts"),
            '\nimport { Judge } from "@rat-stack/judge-router";\nexport { Judge };\n',
            { flag: "a" }
          );

          const retained = yield* runCheck();
          expect(retained.status, retained.output).toBe(1);
          expect(retained.output).toContain(
            "Cannot find module '@rat-stack/judge-router'"
          );
        })
    );
  });
});
