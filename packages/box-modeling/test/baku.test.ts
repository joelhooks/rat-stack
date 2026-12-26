import { runInNewContext } from "node:vm";

import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";

import { BakuConfig, bakuEngine, programFor } from "../src/baku.js";
import { countsOf, topologyOf } from "../src/cage.js";
import type { Cage } from "../src/cage.js";
import { EngineMove, ModelEngine } from "../src/engine.js";
import { build, joinCages, Primitive } from "../src/shapes.js";
import { item } from "../src/vector.js";

const box = build(
  Primitive.cases.Box.make({
    size: { x: 10, y: 10, z: 10 },
    segments: { x: 2, y: 2, z: 2 },
  })
);

const tube = build(
  Primitive.cases.Tube.make({
    along: "y",
    radius: 5,
    length: 10,
    sides: 8,
    segments: 2,
  })
);

const facesAt = (cage: typeof Cage.Type, y: number) =>
  cage.faces.flatMap((face, id) =>
    face.every((vertex) => item(cage.positions, vertex)[1] === y) ? [id] : []
  );

const edgesAt = (cage: typeof Cage.Type, y: number) =>
  topologyOf(cage).edges.filter((edge) =>
    edge.every((vertex) => item(cage.positions, vertex)[1] === y)
  );

const rungs = topologyOf(box).edges.flatMap(([a, b]) => {
  const [low, high] =
    item(box.positions, a)[1] < item(box.positions, b)[1] ? [a, b] : [b, a];

  return item(box.positions, low)[1] === -5 &&
    item(box.positions, high)[1] === 0
    ? [[low, high] as const]
    : [];
});

it("the job reaches the program as data, whatever it holds", () => {
  const names = [
    '"); throw new Error("out"); //',
    "`+process.exit(1)+`",
    "\u2028\u2029",
    "__proto__",
  ];

  for (const name of names) {
    const job = JSON.stringify({ name, ["__proto__"]: name });
    const program = programFor("job.name;", "/models", job);

    expect(runInNewContext(program)).toBe(name);
  }
});

const engineText = process.env.BOX_MODELING_TEST_ENGINE ?? "";

const readEngine = Schema.decodeUnknownEffect(
  Schema.fromJsonString(BakuConfig)
);

const layer = Layer.unwrap(
  readEngine(engineText).pipe(Effect.orDie, Effect.map(bakuEngine))
).pipe(Layer.provideMerge(NodeServices.layer));

describe.skipIf(engineText === "")(
  engineText === ""
    ? "Baku: SKIPPED, no engine was tested. Set BOX_MODELING_TEST_ENGINE to run these"
    : "Baku",
  () => {
    it.effect.each([
      {
        move: EngineMove.cases.ExtrudeFaces.make({ faces: facesAt(box, -5) }),
        cage: box,
        points: 8,
        faces: 8,
        kept: 26,
      },
      {
        move: EngineMove.cases.Inset.make({
          faces: facesAt(box, -5),
          width: 1,
          depth: 0,
          fromBorders: true,
        }),
        cage: box,
        points: 8,
        faces: 8,
        kept: 26,
      },
      {
        move: EngineMove.cases.Cut.make({ rungs, shares: [0.2, 0.7] }),
        cage: box,
        points: 16,
        faces: 16,
        kept: 26,
      },
      {
        move: EngineMove.cases.Bevel.make({
          edges: edgesAt(box, 0),
          width: 1,
          segments: 1,
        }),
        cage: box,
        points: 8,
        faces: 8,
        kept: 18,
      },
      {
        move: EngineMove.cases.Fill.make({ edges: edgesAt(tube, -5) }),
        cage: tube,
        points: 1,
        faces: 4,
        kept: 24,
      },
      {
        move: EngineMove.cases.MergeToMiddle.make({
          vertices: item(box.faces, item(facesAt(box, -5), 0)),
        }),
        cage: box,
        points: -3,
        faces: -1,
        kept: 23,
      },
      {
        move: EngineMove.cases.DissolveEdges.make({ edges: edgesAt(box, 0) }),
        cage: box,
        points: -8,
        faces: -8,
        kept: 18,
      },
    ])(
      "$move._tag says which points are old, and each old point is claimed once",
      ({ move, cage, points, faces, kept }) =>
        Effect.gen(function* origins() {
          const engine = yield* ModelEngine;
          const edited = yield* engine.edit(cage, move);
          const known = edited.origins.filter((origin) => origin !== null);

          expect(edited.cage.positions.length - cage.positions.length).toBe(
            points
          );
          expect(edited.cage.faces.length - cage.faces.length).toBe(faces);
          expect(known).toHaveLength(kept);
          expect(new Set(known).size).toBe(kept);

          for (const [vertex, origin] of edited.origins.entries()) {
            if (origin !== null && !EngineMove.guards.MergeToMiddle(move)) {
              const now = item(edited.cage.positions, vertex);
              const was = item(cage.positions, origin);

              expect(
                Math.hypot(now[0] - was[0], now[1] - was[1], now[2] - was[2])
              ).toBeLessThan(1e-3);
            }
          }
        }).pipe(Effect.provide(layer))
    );

    it.effect(
      "points that share one place keep their own names, on touching sheets and on the middle line",
      () =>
        Effect.gen(function* sharedPlace() {
          const engine = yield* ModelEngine;

          const sheet = build(
            Primitive.cases.Sheet.make({
              facing: "z",
              width: 8,
              height: 8,
              across: 2,
              down: 2,
            })
          );

          const closed = joinCages(sheet, sheet);
          const size = sheet.positions.length;

          for (const move of [
            EngineMove.cases.Inset.make({
              faces: [4],
              width: 1,
              depth: 0,
              fromBorders: true,
            }),
            EngineMove.cases.ExtrudeFaces.make({ faces: [4, 5] }),
          ]) {
            const edited = yield* engine.edit(closed, move);
            const known = edited.origins.filter((origin) => origin !== null);

            expect(new Set(known).size).toBe(size * 2);
            expect(known).toHaveLength(size * 2);

            for (const face of edited.cage.faces) {
              const sheets = new Set(
                face.flatMap((vertex) => {
                  const origin = item(edited.origins, vertex);

                  return origin === null ? [] : [origin < size];
                })
              );

              expect(sheets.size).toBeLessThanOrEqual(1);
            }
          }
        }).pipe(Effect.provide(layer))
    );

    it.effect("a move that can't be done is refused by name", () =>
      Effect.gen(function* refusals() {
        const engine = yield* ModelEngine;

        const missing = yield* Effect.flip(
          engine.edit(
            box,
            EngineMove.cases.DissolveEdges.make({ edges: [[0, 9999]] })
          )
        );

        const stuck = yield* Effect.flip(
          engine.edit(
            tube,
            EngineMove.cases.Bridge.make({ edges: edgesAt(tube, -5), cuts: 0 })
          )
        );

        expect(missing._tag).toBe("EngineRefused");
        expect(stuck._tag).toBe("EngineRefused");
      }).pipe(Effect.provide(layer))
    );

    it.effect(
      "a saved model opens the same, and is never overwritten by accident",
      () =>
        Effect.gen(function* saves() {
          const engine = yield* ModelEngine;

          const options = {
            name: "box-modeling-test",
            mirror: false,
            levels: 1,
            glb: false,
          };

          yield* engine.save(box, { ...options, replace: true });

          const clash = yield* Effect.flip(
            engine.save(box, { ...options, replace: false })
          );

          const opened = yield* engine.open("box-modeling-test");

          const surface = yield* engine.surface(box, {
            mirror: false,
            levels: 1,
          });

          expect(clash._tag).toBe("NameTaken");
          expect(opened).toEqual({ cage: box, mirror: false });
          expect(countsOf(surface).quads).toBe(box.faces.length * 4);
        }).pipe(Effect.provide(layer))
    );
  }
);
