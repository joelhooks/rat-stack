import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { encode } from "fast-png";

import { loopThrough, positionOf, topologyOf } from "../src/cage.js";
import { blankCanvas, drawLine } from "../src/canvas.js";
import {
  addPrimitive,
  lookAt,
  openModel,
  placePoints,
  slideEdges,
  loadReferences,
  tidy,
} from "../src/moves.js";
import { readable, toRgb } from "../src/plate.js";
import { name } from "../src/seams.js";
import { Pick } from "../src/select.js";
import { Primitive } from "../src/shapes.js";
import { item } from "../src/vector.js";
import { Workbench } from "../src/workbench.js";
import { makeBench } from "./bench.js";

const SIZE = 200;

const pictureOf = (inside: (x: number, z: number) => boolean) => {
  const data = new Uint8Array(SIZE * SIZE * 3);

  for (let place = 0; place < SIZE * SIZE; place += 1) {
    const x = ((place % SIZE) - SIZE / 2) / 2;
    const z = (SIZE / 2 - Math.floor(place / SIZE)) / 2;

    data.set(inside(x, z) ? [180, 60, 40] : [150, 150, 150], place * 3);
  }

  return encode({ width: SIZE, height: SIZE, data, channels: 3, depth: 8 });
};

const gapAgainst = Effect.fnUntraced(function* gapAgainst(
  inside: (x: number, z: number) => boolean
) {
  const bench = makeBench(new Map([["front.png", pictureOf(inside)]]));

  return yield* Effect.gen(function* measured() {
    yield* openModel({ mirror: false, levels: 0 });
    yield* addPrimitive({
      form: Primitive.cases.Box.make({
        size: { x: 40, y: 40, z: 40 },
        segments: { x: 2, y: 2, z: 2 },
      }),
      picture: false,
    });
    yield* loadReferences({
      plates: [
        {
          view: "front",
          file: "front.png",
          origin: [SIZE / 2, SIZE / 2],
          mmPerPixel: 0.5,
        },
      ],
    });

    return (yield* lookAt({ views: ["front"], styles: ["cage"] })).gaps;
  }).pipe(Effect.provide(bench.layer));
});

const square = (half: number) => (x: number, z: number) =>
  Math.abs(x) < half && Math.abs(z) < half;

describe("the gap between the model and the picture", () => {
  it.effect("is nothing for the same square, and 4 mm for one 4 mm wider", () =>
    Effect.gen(function* sizes() {
      const [same] = yield* gapAgainst(square(20));
      const [wider] = yield* gapAgainst(square(24));

      expect(same?.meanMm).toBeLessThan(0.6);
      expect(same?.missing.meanMm).toBeLessThan(0.6);
      expect(wider?.meanMm).toBeGreaterThan(3.4);
      expect(wider?.meanMm).toBeLessThan(4.6);
    })
  );

  it.effect("isn't given for a picture with no subject", () =>
    Effect.gen(function* empty() {
      expect(yield* gapAgainst(() => false)).toEqual([]);
    })
  );

  it.effect("shows an arm the model lacks", () =>
    Effect.gen(function* arm() {
      const [gap] = yield* gapAgainst(
        (x, z) => square(20)(x, z) || (x >= 0 && x < 48 && Math.abs(z) < 3)
      );

      expect(gap?.missing.worst[0]?.mm).toBeGreaterThan(24);
      expect(gap?.missing.meanMm).toBeGreaterThan(2);
    })
  );
});

const paletteImage = (depth: 1 | 8, data: readonly number[]) =>
  toRgb(
    readable({
      width: 3,
      height: 1,
      channels: 1,
      depth,
      data: Uint8Array.from(data),
      text: {},
      palette: [
        [150, 150, 150],
        [180, 60, 40],
      ],
    })
  );

it("a palette picture keeps its colours", () => {
  const seen = [150, 150, 150, 180, 60, 40, 150, 150, 150];

  expect([...paletteImage(8, [0, 1, 0])]).toEqual(seen);
  expect([...paletteImage(1, [0b0100_0000])]).toEqual(seen);
});

const boxed = Effect.fnUntraced(function* boxed(mirror: boolean) {
  yield* openModel({ mirror, levels: 0 });
  yield* addPrimitive({
    form: Primitive.cases.Box.make({
      size: { x: 40, y: 40, z: 40 },
      segments: { x: 4, y: 2, z: 4 },
    }),
    picture: false,
  });
});

const front = Pick.cases.Facing.make({ towards: "-y", degrees: 10 });

const corner = (x: number, z: number) =>
  Pick.cases.Near.make({ kind: "vertices", at: { x, y: -20, z } });

it.effect("flatten puts a bumpy side on the plane nearest to it", () =>
  Effect.gen(function* flat() {
    yield* boxed(false);
    yield* placePoints({
      points: [
        { pick: corner(-10, 10), to: { y: -21 } },
        { pick: corner(10, 10), to: { y: -21 } },
      ],
      picture: false,
    });
    yield* tidy({ on: [front], how: "flatten", times: 2, picture: false });

    const { model } = yield* (yield* Workbench).current();

    const depths = model.cage.positions.flatMap(([, y]) =>
      y < -15 ? [y] : []
    );

    expect(depths.length).toBe(25);
    expect(Math.min(...depths)).toBeGreaterThan(-20.4);
    expect(Math.max(...depths)).toBeLessThan(-19.9);
  }).pipe(Effect.provide(makeBench().layer))
);

it.effect(
  "with the mirror on, placing a point on his right folds the place too",
  () =>
    Effect.gen(function* right() {
      yield* boxed(true);
      yield* placePoints({
        points: [{ pick: corner(-20, 20), to: { x: -24, y: -20, z: 20 } }],
        picture: false,
      });

      const { model } = yield* (yield* Workbench).current();

      expect(model.cage.positions).toContainEqual([24, -20, 20]);
    }).pipe(Effect.provide(makeBench().layer))
);

it("a loop along a half tube's rim stops at the middle line", () => {
  const around = [0, 45, 90, 135, 180].map((degrees) => {
    const angle = (degrees * Math.PI) / 180;

    return [
      Math.round(Math.sin(angle) * 1e6) / 1e5,
      Math.cos(angle) * 10,
    ] as const;
  });

  const cage = {
    positions: [0, 10].flatMap((z) =>
      around.map(([x, y]) => [x, y, z] as const)
    ),
    faces: [0, 1, 2, 3].map((step) => [step, step + 1, step + 6, step + 5]),
  };

  const topology = topologyOf(cage);
  const start = topology.edgeBetween(1, 2) ?? -1;
  const { edges, vertices, ends } = loopThrough(topology, start);

  expect(edges).toHaveLength(4);
  expect(ends).toEqual(["centre", "centre"]);
  expect(
    vertices.every((vertex) => item(positionOf(cage, vertex), 2) === 0)
  ).toBe(true);
});

it("a line running far off the picture costs no more than one across it", () => {
  const canvas = blankCanvas(64, 64, [255, 255, 255]);
  const began = performance.now();

  drawLine(
    canvas,
    [-1e12, 32, 0],
    [1e12, 32, 0],
    { colour: [0, 0, 0], width: 1, strength: 1, hidden: 1 },
    1
  );

  expect(performance.now() - began).toBeLessThan(200);
  expect(canvas.pixels[(32 * 64 + 10) * 3]).toBe(0);
});

it.effect("whatever tool moves a locked point, the change is refused", () =>
  Effect.gen(function* locked() {
    yield* boxed(false);
    yield* name({
      name: "held",
      as: "group",
      on: [corner(20, 20)],
      lock: true,
    });

    const bench = yield* Workbench;
    const { revision } = yield* bench.current();

    const refused = yield* Effect.flip(
      bench.change(false, (model) =>
        Effect.succeed({
          did: "Shifted everything",
          model: {
            ...model,
            cage: {
              ...model.cage,
              positions: model.cage.positions.map(
                ([x, y, z]) => [x, y, z + 1] as const
              ),
            },
          },
        })
      )
    );

    expect(refused._tag).toBe("SeamHeld");
    expect((yield* bench.current()).revision).toBe(revision);
  }).pipe(Effect.provide(makeBench().layer))
);

it.effect(
  "with the mirror on, sliding towards his right slides the same way on his left",
  () =>
    Effect.gen(function* slide() {
      const at = { x: -10, y: -20, z: 5 };

      yield* boxed(true);
      yield* slideEdges({
        on: [Pick.cases.Loop.make({ at })],
        towards: { x: -20, y: -20, z: 5 },
        share: 0.5,
        picture: false,
      });

      const { model } = yield* (yield* Workbench).current();
      const across = new Set(model.cage.positions.map(([x]) => Math.round(x)));

      expect([...across].toSorted((a, b) => a - b)).toEqual([0, 15, 20]);
    }).pipe(Effect.provide(makeBench().layer))
);
