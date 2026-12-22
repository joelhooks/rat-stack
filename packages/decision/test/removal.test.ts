import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { waitFor, sendAndAwait } from "@xstate/effect";
import { Effect, FileSystem, Option, Path, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { DecisionStore } from "../src/index.js";
import { startDecision } from "../src/machine.js";
import { disabledDecisionLayer, plainTextPrompt } from "../src/off.js";
import { viewOf } from "../src/view.js";
import { answer, decision, policy, submit } from "./fixture.js";

it.effect("the disabled adapter sends nothing and says so", () =>
  Effect.gen(function* disabled() {
    const actor = yield* startDecision({ decision, policy });
    yield* sendAndAwait(actor, submit(answer("approve")));
    const settled = yield* waitFor(actor, ({ value }) => value === "failed");

    expect(viewOf(settled)).toMatchObject({
      actions: ["edit"],
      failure: {
        effect: "not-applied",
        reason: "disabled",
        retryable: false,
      },
    });

    const store = yield* DecisionStore;
    expect(yield* store.read(decision.id)).toEqual(Option.none());
    expect(yield* store.changes(decision.id).pipe(Stream.runCollect)).toEqual(
      []
    );
  }).pipe(Effect.provide(disabledDecisionLayer))
);

it("the plain-text prompt still asks the whole question", () => {
  expect(plainTextPrompt(decision)).toBe(
    [
      "Send to #general",
      "The draft is ready.",
      "Verdict: Approve (recommended) / Decline",
      "Reply with your choice.",
    ].join("\n")
  );
});

const seams = {
  mounted: `
import { disabledDecisionLayer, plainTextPrompt } from "@rat-stack/decision/off";
import type { Decision } from "@rat-stack/decision";

export const ports = disabledDecisionLayer;

export const ask = (decision: typeof Decision.Type) => plainTextPrompt(decision);
`,
  host: `
import { ask } from "./decision-seam.js";

export const prompt = ask({
  id: "synthetic",
  revision: 0,
  title: "Ship it?",
  axes: [
    {
      key: "verdict",
      label: "Verdict",
      options: [{ value: "yes", label: "Yes" }],
    },
  ],
});
`,
  retained: `
export { DecisionTransport } from "@rat-stack/decision";
`,
};

it.layer(NodeServices.layer)("cartridge removal", (test) => {
  test.effect(
    "a host typechecks with the off seam, then without the package, and rejects a retained import",
    () =>
      Effect.gen(function* removal() {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const cartridge = path.resolve(import.meta.dirname, "..");
        const root = path.resolve(cartridge, "../..");

        const readme = yield* fs.readFileString(
          path.join(cartridge, "README.md")
        );

        const recipe = readme.split("## Remove the cartridge")[1] ?? "";

        const fallback = /```ts\n(?<source>[\s\S]*?)```/u.exec(recipe)?.groups
          ?.source;

        for (const state of ["Disabled", "Removed", "Destroyed"]) {
          expect(recipe).toContain(`- **${state}**:`);
        }

        const host = yield* fs.makeTempDirectoryScoped({
          prefix: "decision-removal-",
        });

        const scope = path.join(host, "node_modules/@rat-stack");
        yield* fs.makeDirectory(scope, { recursive: true });
        yield* fs.symlink(
          path.join(cartridge, "node_modules/effect"),
          path.join(host, "node_modules/effect")
        );
        const link = path.join(scope, "decision");
        yield* fs.symlink(cartridge, link);
        const seam = path.join(host, "decision-seam.ts");
        const consumer = path.join(host, "host.ts");
        yield* fs.writeFileString(seam, seams.mounted);
        yield* fs.writeFileString(consumer, seams.host);
        yield* fs.writeFileString(
          path.join(host, "package.json"),
          JSON.stringify({ type: "module" })
        );
        yield* fs.writeFileString(
          path.join(host, "tsconfig.json"),
          JSON.stringify({
            compilerOptions: {
              lib: ["ES2023", "DOM"],
              module: "NodeNext",
              noEmit: true,
              skipLibCheck: true,
              strict: true,
              target: "ES2023",
              types: [],
            },
            include: ["*.ts"],
          })
        );

        const typecheck = Effect.gen(function* typecheck() {
          const handle = yield* spawner.spawn(
            ChildProcess.make(
              path.join(root, "node_modules/.bin/tsrs"),
              ["--noEmit", "-p", "tsconfig.json"],
              { cwd: host }
            )
          );

          const output = yield* Stream.mkString(Stream.decodeText(handle.all));

          return { output, status: yield* handle.exitCode };
        });

        const mounted = yield* typecheck;
        expect(mounted.status, mounted.output).toBe(0);

        yield* fs.remove(link);
        yield* fs.writeFileString(
          seam,
          `${fallback}\nexport const ask = promptFor;\n`
        );
        const removed = yield* typecheck;
        expect(removed.status, removed.output).toBe(0);

        yield* fs.writeFileString(path.join(host, "left.ts"), seams.retained);
        const retained = yield* typecheck;
        expect(retained.status, retained.output).not.toBe(0);
        expect(retained.output).toContain(
          "Cannot find module '@rat-stack/decision'"
        );
      })
  );
});
