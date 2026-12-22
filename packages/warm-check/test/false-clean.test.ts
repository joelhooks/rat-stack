import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { runCommand } from "../src/run-command.js";
import {
  cleanApp,
  coldEngine,
  isProcessAlive,
  makeCheckout,
  plantedBugs,
  plantedCodes,
  platformLayer,
  warmEngine,
} from "./fixtures/checkout.js";

const app = { scope: "project", target: "@fixture/app" } as const;

const appFile = "packages/app/src/index.ts";

const codesOf = ({
  diagnostics,
}: {
  readonly diagnostics: readonly { readonly code: number }[];
}) => diagnostics.map(({ code }) => code);

it.layer(platformLayer)("false-clean traps", (test) => {
  test.effect(
    "an edit on disk is reported by the very next warm check, and so is its fix",
    () =>
      Effect.gen(function* staleSnapshot() {
        const checkout = yield* makeCheckout;
        const engine = yield* warmEngine({ root: checkout.root });

        expect(yield* engine.checkTypes(app)).toEqual({
          checkedFiles: 1,
          diagnostics: [],
          scope: "project",
          source: "warm",
        });

        for (const scope of [
          app,
          { scope: "file", target: appFile } as const,
        ]) {
          yield* checkout.write(appFile, plantedBugs);
          const planted = yield* engine.checkTypes(scope);
          expect(planted.source, (yield* engine.status).note).toBe("warm");
          expect(codesOf(planted)).toEqual(plantedCodes);
          expect(planted.diagnostics[0]).toEqual({
            code: 2322,
            col: 14,
            file: appFile,
            line: 6,
            message: "Type 'number' is not assignable to type 'string'.",
            severity: "error",
          });
          expect(planted.diagnostics[1]?.rule).toBe("floatingEffect");

          yield* checkout.write(appFile, cleanApp);
          expect(codesOf(yield* engine.checkTypes(scope))).toEqual([]);
        }
      })
  );

  test.effect(
    "an edit the compiler hears about late is still in the next warm check",
    () =>
      Effect.gen(function* lateEdit() {
        const checkout = yield* makeCheckout;

        const engine = yield* warmEngine({
          compiler: checkout.lateEditCompiler,
          root: checkout.root,
        });

        expect(codesOf(yield* engine.checkTypes(app))).toEqual([]);
        yield* checkout.write(appFile, plantedBugs);
        const planted = yield* engine.checkTypes(app);
        expect(codesOf(planted)).toEqual(plantedCodes);
        expect(planted.source, (yield* engine.status).note).toBe("warm");
      })
  );

  test.effect(
    "a created, broken or deleted dependency reaches the next check",
    () =>
      Effect.gen(function* changedDependency() {
        const checkout = yield* makeCheckout;
        const engine = yield* warmEngine({ root: checkout.root });
        yield* engine.checkTypes(app);

        yield* checkout.write(
          "packages/app/src/extra.ts",
          "export const extra: string = 1;\n"
        );
        const created = yield* engine.checkTypes(app);
        expect(created.checkedFiles).toBe(2);
        expect(codesOf(created)).toEqual([2322]);
        yield* checkout.remove("packages/app/src/extra.ts");

        yield* checkout.write(
          "packages/lib/src/index.ts",
          'export const shared = "text";\n'
        );
        expect(codesOf(yield* engine.checkTypes(app))).toEqual([2375]);

        yield* checkout.remove("packages/lib/src/index.ts");
        const deleted = yield* engine.checkTypes(app);
        expect(codesOf(deleted)).toContain(2307);
        expect(deleted.checkedFiles).toBe(1);
      })
  );

  test.effect(
    "an unpatched compiler is refused, and the cold answer still has the Effect errors",
    () =>
      Effect.gen(function* unpatchedCompiler() {
        const checkout = yield* makeCheckout;

        const engine = yield* warmEngine({
          compiler: checkout.unpatchedCompiler,
          root: checkout.root,
        });

        yield* checkout.write(appFile, plantedBugs);
        const report = yield* engine.checkTypes(app);
        expect(report.source).toBe("cold");
        expect(codesOf(report)).toEqual(plantedCodes);

        const status = yield* engine.status;
        expect(status.mode).toBe("cold");
        expect(status.compilerVersion).not.toContain("+effect-tsgo");
        expect(status.note).toContain("no Effect diagnostics");
      })
  );

  test.effect(
    "a patched compiler that misses the planted floating Effect is refused",
    () =>
      Effect.gen(function* blindCanary() {
        const checkout = yield* makeCheckout;
        yield* checkout.remove("node_modules/effect");
        yield* checkout.write(
          "node_modules/effect/package.json",
          JSON.stringify({ name: "effect", version: "4.2.0" })
        );
        yield* checkout.write(
          "node_modules/effect/dist/index.d.ts",
          "export declare const Effect: { succeed: (value: number) => number };\n"
        );
        const engine = yield* warmEngine({ root: checkout.root });
        yield* checkout.write(appFile, plantedBugs);

        const report = yield* engine.checkTypes(app);
        expect(report.source).toBe("cold");
        expect(codesOf(report)).toEqual(plantedCodes);
        expect((yield* engine.status).note).toContain(
          "missed a planted floating Effect (TS377001)"
        );
      })
  );

  test.effect(
    "a sibling workspace's warning stays out of this project and shows in its own",
    () =>
      Effect.gen(function* wrongProject() {
        const checkout = yield* makeCheckout;
        const warm = yield* warmEngine({ root: checkout.root });
        const cold = yield* coldEngine({ root: checkout.root });

        const { stdout } = yield* runCommand(checkout.root, checkout.compiler, [
          "--noEmit",
          "-p",
          "packages/app/tsconfig.json",
        ]);

        expect(stdout).toContain("packages/lib/src/index.ts");

        for (const [engine, source] of [
          [warm, "warm"],
          [cold, "cold"],
        ] as const) {
          const own = yield* engine.checkTypes(app);
          expect(own).toMatchObject({ checkedFiles: 1, source });
          expect(own.diagnostics).toEqual([]);

          const sibling = yield* engine.checkTypes({
            scope: "project",
            target: "packages/lib",
          });

          expect(
            sibling.diagnostics.map(({ file, rule, severity }) => ({
              file,
              rule,
              severity,
            }))
          ).toEqual([
            {
              file: "packages/lib/src/index.ts",
              rule: "lazyEffect",
              severity: "warning",
            },
          ]);
        }
      })
  );

  test.effect("warm and cold report the same diagnostics word for word", () =>
    Effect.gen(function* parity() {
      const checkout = yield* makeCheckout;
      const warm = yield* warmEngine({ root: checkout.root });
      const cold = yield* coldEngine({ root: checkout.root });

      for (const source of [
        plantedBugs,
        "export const open = {\n",
        'import { gone } from "./gone.js";\nexport const kept = gone;\n',
        'import { shared } from "../../lib/src/index.js";\nexport const nested: { a: { b: string } } = { a: { b: shared } };\n',
      ]) {
        yield* checkout.write(appFile, source);
        const warmed = yield* warm.checkTypes(app);
        const chilled = yield* cold.checkTypes(app);
        expect(warmed.source, (yield* warm.status).note).toBe("warm");
        expect(chilled.source).toBe("cold");
        expect(chilled.diagnostics.length).toBeGreaterThan(0);
        expect(warmed.diagnostics).toEqual(chilled.diagnostics);
      }
    })
  );

  test.effect("a killed compiler never turns into a clean report", () =>
    Effect.gen(function* killedCompiler() {
      const checkout = yield* makeCheckout;

      const engine = yield* warmEngine({
        compiler: checkout.recordedCompiler,
        root: checkout.root,
      });

      yield* engine.checkTypes(app);
      const [first] = yield* checkout.startedCompilers;
      expect(first).toBeDefined();
      yield* checkout.write(appFile, plantedBugs);
      process.kill(first ?? Number.NaN, "SIGKILL");

      expect(codesOf(yield* engine.checkTypes(app))).toEqual(plantedCodes);
    })
  );

  test.effect(
    "a compiler that says nothing is an error, not a clean file",
    () =>
      Effect.gen(function* silentCompiler() {
        const checkout = yield* makeCheckout;

        const compiler = yield* checkout.script(
          "silent-tsc",
          `case "$*" in *--version*|*--showConfig*) exec ${checkout.compiler} "$@";; esac\nexit 3`
        );

        const engine = yield* warmEngine({ compiler, root: checkout.root });
        const failure = yield* Effect.flip(engine.checkTypes(app));
        expect(failure._tag).toBe("CheckerUnavailable");
        expect(failure.message).toContain("This is not a clean result");
      })
  );

  test.effect(
    "a sibling syntax error that stops a cold run is reported, not hidden",
    () =>
      Effect.gen(function* blockedColdRun() {
        const checkout = yield* makeCheckout;
        const cold = yield* coldEngine({ root: checkout.root });
        yield* checkout.write(appFile, plantedBugs);
        yield* checkout.write(
          "packages/lib/src/index.ts",
          "export const shared = {\n"
        );
        const report = yield* cold.checkTypes(app);
        expect(report.diagnostics.map(({ file }) => file)).toContain(
          "packages/lib/src/index.ts"
        );
      })
  );
});

it.layer(platformLayer)("compiler lifetime", (test) => {
  test.effect(
    "restarts the compiler for a lockfile, manifest or tsconfig change, and only then",
    () =>
      Effect.gen(function* fingerprintChanges() {
        const checkout = yield* makeCheckout;

        const engine = yield* warmEngine({
          compiler: checkout.recordedCompiler,
          root: checkout.root,
        });

        yield* engine.checkTypes(app);
        yield* checkout.write(appFile, `${cleanApp}\nexport const more = 1;\n`);
        yield* engine.checkTypes(app);
        expect(yield* checkout.startedCompilers).toHaveLength(1);
        const { fingerprint } = yield* engine.status;

        for (const [index, [file, content]] of (
          [
            ["node_modules/.pnpm/lock.yaml", "lockfileVersion: '9.1'\n"],
            ["packages/lib/package.json", '{"name":"@fixture/lib"}'],
            ["packages/lib/tsconfig.json", '{"include":["src"]}'],
          ] as const
        ).entries()) {
          yield* checkout.write(file, content);
          expect((yield* engine.checkTypes(app)).source).toBe("warm");
          expect(yield* checkout.startedCompilers).toHaveLength(index + 2);
        }

        const status = yield* engine.status;
        expect(status.fingerprint).not.toBe(fingerprint);
        expect(status.mode).toBe("warm");
        expect(status.memoryBytes).toBeGreaterThan(0);

        const pids = yield* checkout.startedCompilers;
        expect(pids.filter(isProcessAlive)).toEqual(pids.slice(-1));
      })
  );

  test.effect(
    "answers, then stops a compiler that passed its memory limit",
    () =>
      Effect.gen(function* memoryLimit() {
        const checkout = yield* makeCheckout;
        yield* checkout.write(appFile, plantedBugs);

        const engine = yield* warmEngine({
          compiler: checkout.recordedCompiler,
          maxResidentBytes: 1,
          root: checkout.root,
        });

        const report = yield* engine.checkTypes(app);
        expect(report.source).toBe("warm");
        expect(codesOf(report)).toEqual(plantedCodes);
        expect((yield* engine.status).note).toContain("was stopped");
        expect(
          (yield* checkout.startedCompilers).filter(isProcessAlive)
        ).toEqual([]);
      })
  );

  test.effect("closing the scope ends the compiler process", () =>
    Effect.gen(function* scopedCompiler() {
      const checkout = yield* makeCheckout;

      yield* Effect.scoped(
        Effect.gen(function* useOnce() {
          const engine = yield* warmEngine({
            compiler: checkout.recordedCompiler,
            root: checkout.root,
          });

          yield* engine.checkTypes(app);
          expect(
            (yield* checkout.startedCompilers).filter(isProcessAlive)
          ).toHaveLength(1);
        })
      );
      expect((yield* checkout.startedCompilers).filter(isProcessAlive)).toEqual(
        []
      );
    })
  );
});

it.layer(platformLayer)("check scopes", (test) => {
  test.effect(
    "changed covers edited and new files, and names files no project includes",
    () =>
      Effect.gen(function* changedScope() {
        const checkout = yield* makeCheckout;
        yield* checkout.commit;
        const warm = yield* warmEngine({ root: checkout.root });
        const cold = yield* coldEngine({ root: checkout.root });

        expect(yield* warm.checkTypes({ scope: "changed" })).toMatchObject({
          checkedFiles: 0,
          diagnostics: [],
        });
        yield* checkout.write(appFile, plantedBugs);
        yield* checkout.write(
          "packages/lib/src/new.ts",
          "export const fresh: string = 1;\n"
        );
        yield* checkout.write("loose.ts", "export const loose: string = 1;\n");

        for (const engine of [warm, cold]) {
          const report = yield* engine.checkTypes({ scope: "changed" });
          expect(report.checkedFiles).toBe(2);
          expect(report.unchecked).toEqual(["loose.ts"]);
          expect(codesOf(report)).toEqual([...plantedCodes, 2322]);
        }
      })
  );

  test.effect("refuses targets it cannot check, naming the reason", () =>
    Effect.gen(function* refusedTargets() {
      const checkout = yield* makeCheckout;
      yield* checkout.write("loose.ts", "export const loose = 1;\n");
      const engine = yield* coldEngine({ root: checkout.root });

      for (const [input, tag] of [
        [{ scope: "file" }, "TargetRequired"],
        [{ scope: "file", target: "loose.ts" }, "TargetNotInProject"],
        [{ scope: "file", target: "missing.ts" }, "TargetOutsideCheckout"],
        [{ scope: "file", target: "/etc/hosts" }, "TargetOutsideCheckout"],
        [{ scope: "project", target: "../.." }, "TargetOutsideCheckout"],
        [{ scope: "project" }, "TargetNotInProject"],
        [{ scope: "changed", target: "--output=x" }, "UnknownRevision"],
        [{ scope: "changed", target: "no-such-ref" }, "UnknownRevision"],
      ] as const) {
        const failure = yield* Effect.flip(engine.checkTypes(input));
        expect(failure._tag, JSON.stringify(input)).toBe(tag);
      }
    })
  );
});
