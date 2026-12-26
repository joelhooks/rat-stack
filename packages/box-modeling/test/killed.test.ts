// @effect-diagnostics-next-line nodeBuiltinImport:off -- The test needs the raw process, to kill it without any cleanup.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path } from "effect";

import { Ledger, ledgerLayer } from "../src/ledger.js";

const committer = fileURLToPath(
  new URL("fixtures/committer.mjs", import.meta.url)
);

const start = (file: string, agent: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const child = spawn(process.execPath, [committer, file, agent], {
        stdio: ["ignore", "pipe", "ignore"],
      });

      const said = { landed: 0 };

      child.stdout.on("data", (chunk: Buffer) => {
        said.landed += chunk.toString().split("\n").length - 1;
      });

      return { child, said, agent };
    }),
    ({ child }) =>
      Effect.sync(() => {
        child.kill("SIGKILL");
      })
  );

it.live(
  "processes killed while they commit leave one unbroken history, and no lock",
  () =>
    Effect.gen(function* killed() {
      const files = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const folder = yield* files.makeTempDirectoryScoped();
      const file = path.join(folder, "model.sqlite");

      // oxlint-disable-next-line unicorn/no-array-method-this-argument -- Effect.forEach is the Effect combinator, not Array#forEach with a thisArg.
      const crew = yield* Effect.forEach(
        ["ann", "bea", "cyd", "dov"],
        (agent) => start(file, agent)
      );

      for (const { child, said } of crew) {
        yield* Effect.callback<boolean>((resume) => {
          const check = () => {
            if (said.landed >= 2 || child.exitCode !== null) {
              resume(Effect.succeed(true));
            }
          };

          child.stdout.on("data", check);
          child.on("exit", check);
          check();
        });

        child.kill("SIGKILL");
      }

      yield* Effect.gen(function* after() {
        const ledger = yield* Ledger;
        const { moves } = yield* ledger.since(0);
        const { revision, points } = yield* ledger.facts;

        expect(moves.length).toBeGreaterThanOrEqual(8);
        expect(moves.map((move) => move.revision)).toEqual(
          moves.map((_, place) => place + 1)
        );
        expect(revision).toBe(moves.length);
        expect(Object.keys(points)).toHaveLength(moves.length * 20);

        for (const { agent, said } of crew) {
          const kept = moves.filter(({ by }) => by === agent).length;

          expect(kept).toBeGreaterThanOrEqual(said.landed);
          expect(kept).toBeLessThanOrEqual(said.landed + 1);
        }

        const next = yield* ledger.commit({
          base: revision,
          did: "still open",
          patch: { points: [], faces: [], names: [] },
          reads: { points: [], faces: [], names: [] },
          undoes: null,
          place: null,
        });

        expect(next).toBe(revision + 1);
      }).pipe(Effect.provide(ledgerLayer({ file, model: "m", agent: "eve" })));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
);
