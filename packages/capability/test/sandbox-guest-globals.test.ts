import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { forbiddenGuestGlobals } from "../src/sandbox-guest-globals.js";
import { Sandbox, invokeFailure } from "../src/sandbox-service.js";
import { layerSubprocess } from "../src/sandbox-subprocess.js";
import {
  codeGenerationCanaries,
  consoleProbe,
  guestGlobalProbe,
  isolatedGlobal,
  rejectedModules,
  requiredAbsent,
} from "./fixtures/sandbox-conformance.js";

const TestLayer = Layer.provide(
  layerSubprocess({ timeout: "5 seconds" }),
  NodeServices.layer
);

const noTools = () =>
  Effect.succeed(invokeFailure("UnknownCapability", "no tools in this probe"));

const guest = (code: string) =>
  Sandbox.use((sandbox) =>
    sandbox.run(code, noTools, [], { maxOutputBytes: 256 })
  );

describe("subprocess Sandbox guest globals", () => {
  it("keeps every required name in the policy even when Node lacks that API", () => {
    expect(forbiddenGuestGlobals).toEqual(
      expect.arrayContaining([...requiredAbsent])
    );
  });

  it.layer(TestLayer)("hides every forbidden global", (test) => {
    for (const name of requiredAbsent) {
      test.effect(`gives the guest no ${name}`, () =>
        Effect.gen(function* probe() {
          const run = yield* guest(guestGlobalProbe(name));

          expect(run.diagnostic).toBeNull();
          expect(run.result).toEqual(isolatedGlobal);
        })
      );
    }

    test.effect(
      "rejects imports without evaluating the body, but accepts import as text",
      () =>
        Effect.gen(function* modules() {
          for (const code of rejectedModules) {
            const run = yield* guest(code);

            expect(run.diagnostic?.kind, code).toBe("ParseError");
            expect(run.toolCalls).toEqual([]);
          }

          const control = yield* guest(
            'const label = { import: "import()" }; return label.import;'
          );

          expect(control.result).toBe("import()");
        })
    );

    for (const code of codeGenerationCanaries) {
      test.effect(`refuses code generation: ${code}`, () =>
        Effect.gen(function* generation() {
          const run = yield* guest(code);

          expect(run.diagnostic?.kind).toBe("ExecutionFailure");
        })
      );
    }

    test.effect("captures and caps the global console", () =>
      Effect.gen(function* logs() {
        const run = yield* guest(consoleProbe);
        const long = yield* guest('globalThis.console.log("a".repeat(2048));');

        expect(run.result).toBe(true);
        expect(run.logs).toEqual(["log: one", "warn: two"]);
        expect(long.truncated).toBe(true);
        expect(JSON.stringify(long).length).toBeLessThanOrEqual(256);
      })
    );
  });
});
