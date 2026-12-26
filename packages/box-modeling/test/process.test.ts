import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, Exit, Fiber, FileSystem, Path, Schedule } from "effect";

import { bakuEngine } from "../src/baku.js";
import type { Cage } from "../src/cage.js";
import { EngineMove, ModelEngine } from "../src/engine.js";

const triangle: typeof Cage.Type = {
  positions: [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
  ],
  faces: [[0, 1, 2]],
};

const standIn = fileURLToPath(
  new URL("fixtures/stand-in.mjs", import.meta.url)
);

const withStandIn = Effect.fnUntraced(function* withStandIn<A, E>(
  mode: string,
  use: Effect.Effect<A, E, ModelEngine>
) {
  const files = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = yield* files.makeTempDirectoryScoped();
  const log = path.join(folder, "calls.log");

  yield* files.writeFileString(log, "");

  const engine = bakuEngine({
    command: [process.execPath, standIn, log, mode],
    folder: "/models",
    seconds: 1,
  });

  const running = yield* Effect.forkChild(
    Effect.exit(use.pipe(Effect.provide(engine)))
  );

  return {
    running,
    calls: files
      .readFileString(log)
      .pipe(
        Effect.map((text) => text.split("\n").filter((line) => line !== ""))
      ),
  };
});

const surface = Effect.gen(function* surface() {
  const engine = yield* ModelEngine;

  return yield* engine.surface(triangle, { mirror: false, levels: 0 });
});

const endsClean = (calls: readonly string[], runs: number) => {
  const sessions = new Set(calls.map((line) => line.split(" ")[0]));

  expect(calls.filter((line) => line.endsWith(" script"))).toHaveLength(runs);
  expect(calls.at(-1)).toMatch(/^box-[a-z0-9]+ session\.shutdown$/u);
  expect(sessions.size).toBe(1);
};

it.live("the engine's session is shut down after it works", () =>
  Effect.gen(function* works() {
    const { running, calls } = yield* withStandIn(
      "works",
      Effect.andThen(surface, surface)
    );

    const exit = yield* Fiber.join(running);

    expect(exit).toEqual(Exit.succeed(triangle));
    endsClean(yield* calls, 2);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
);

it.live.each([
  ["broken", "EngineRefused"],
  ["nonsense", "EngineUnavailable"],
  ["slow", "EngineTooSlow"],
] as const)(
  "a %s engine gives %s, and its session is still shut down",
  ([mode, tag]) =>
    Effect.gen(function* fails() {
      const { running, calls } = yield* withStandIn(mode, Effect.flip(surface));
      const exit = yield* Fiber.join(running);

      expect(Exit.isSuccess(exit) && exit.value).toHaveProperty("_tag", tag);
      endsClean(yield* calls, 1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
);

it.live("an interrupted move stops the engine and shuts its session down", () =>
  Effect.gen(function* interrupted() {
    const { running, calls } = yield* withStandIn("slow", surface);

    yield* calls.pipe(
      Effect.flatMap((lines) =>
        lines.length > 0 ? Effect.void : Effect.fail("not yet" as const)
      ),
      Effect.retry({ times: 200, schedule: Schedule.spaced("5 millis") })
    );
    yield* Fiber.interrupt(running);
    endsClean(yield* calls, 1);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
);

it.live("a move naming a part the model lacks never starts the engine", () =>
  Effect.gen(function* unknownPart() {
    const { running, calls } = yield* withStandIn(
      "works",
      Effect.gen(function* edit() {
        const engine = yield* ModelEngine;

        return yield* Effect.flip(
          engine.edit(
            triangle,
            EngineMove.cases.ExtrudeFaces.make({ faces: [7] })
          )
        );
      })
    );

    const exit = yield* Fiber.join(running);

    expect(Exit.isSuccess(exit) && exit.value).toHaveProperty(
      "_tag",
      "EngineRefused"
    );
    expect(yield* calls).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
);
