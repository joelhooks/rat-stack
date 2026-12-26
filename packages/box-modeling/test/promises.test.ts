import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import type { Path } from "effect";
import { Effect, FileSystem, Layer } from "effect";
import { decode, encode } from "fast-png";

import { positionOf, topologyOf } from "../src/cage.js";
import { fakeEngine } from "../src/fake.js";
import { benchFilesLayer } from "../src/files.js";
import { soloLedger } from "../src/ledger.js";
import type { LookOptions } from "../src/look.js";
import {
  addPrimitive,
  checkModel,
  loadReferences,
  lookAt,
  moveParts,
  openModel,
  saveModel,
  selectParts,
} from "../src/moves.js";
import { Pick, verticesOf } from "../src/select.js";
import { Primitive } from "../src/shapes.js";
import { cameraOf } from "../src/view.js";
import { Workbench } from "../src/workbench.js";
import { makeBench } from "./bench.js";

const box = Effect.fnUntraced(function* box(mirror: boolean) {
  yield* openModel({ mirror, levels: 0 });
  yield* addPrimitive({
    form: Primitive.cases.Box.make({
      size: { x: 40, y: 20, z: 40 },
      segments: { x: 2, y: 1, z: 2 },
    }),
    picture: false,
  });
});

const PANEL = 200;

const pixelsOf = Effect.fnUntraced(function* pixelsOf(
  options: typeof LookOptions.Type
) {
  const { picture } = yield* lookAt({
    panel: PANEL,
    focus: { at: { x: 0, y: 0, z: 0 }, width: 100 },
    ...options,
  });

  const { data, width, channels } = decode(
    Buffer.from(picture.base64, "base64")
  );

  return (across: number, down: number) =>
    [0, 1, 2].map(
      (channel) => data[(down * width + across) * channels + channel]
    );
});

const isBlue = ([red = 0, , blue = 0]: readonly (number | undefined)[]) =>
  blue - red > 80;

const isRed = ([red = 0, green = 0]: readonly (number | undefined)[]) =>
  red - green > 60;

const lit = (
  at: (across: number, down: number) => readonly (number | undefined)[],
  test: (colour: readonly (number | undefined)[]) => boolean,
  from: number,
  to: number
) => {
  let count = 0;

  for (let across = from; across < to; across += 1) {
    for (let down = 20; down < PANEL - 20; down += 1) {
      count += test(at(across, down)) ? 1 : 0;
    }
  }

  return count;
};

describe("a picture shows what is there", () => {
  it.effect("the cage, in every view, and nothing when there is none", () =>
    Effect.gen(function* cage() {
      yield* openModel({ mirror: false, levels: 0 });
      const empty = yield* pixelsOf({ views: ["front"], styles: ["cage"] });

      expect(lit(empty, isBlue, 20, 180)).toBe(0);
      yield* box(false);

      for (const view of ["front", "left", "top"] as const) {
        const drawn = yield* pixelsOf({ views: [view], styles: ["cage"] });

        expect(lit(drawn, isBlue, 20, 180), view).toBeGreaterThan(100);
      }
    }).pipe(Effect.provide(makeBench().layer))
  );

  it.effect("the left view has the front of the model on its left", () =>
    Effect.gen(function* sides() {
      yield* openModel({ mirror: false, levels: 0 });
      yield* addPrimitive({
        form: Primitive.cases.Box.make({
          size: { x: 10, y: 10, z: 10 },
          segments: { x: 1, y: 1, z: 1 },
        }),
        at: { x: 0, y: -30, z: 0 },
        picture: false,
      });
      const left = yield* pixelsOf({ views: ["left"], styles: ["cage"] });

      expect(lit(left, isBlue, 20, 80)).toBeGreaterThan(20);
      expect(lit(left, isBlue, 120, 180)).toBe(0);
    }).pipe(Effect.provide(makeBench().layer))
  );

  it.effect(
    "from below, his nose is higher than his chin, and the chin is nearer",
    () =>
      Effect.gen(function* below() {
        const camera = cameraOf("below");
        const [, nose, noseDepth] = camera.project([0, -30, 0]);
        const [, brow] = camera.project([0, 0, 0]);
        const [, chin, chinDepth] = camera.project([0, -30, -20]);

        expect(brow).toBeGreaterThan(-30);
        expect(nose).toBeGreaterThan(chin);
        expect(nose).toBeGreaterThan(brow);
        expect(chinDepth).toBeLessThan(noseDepth);
        yield* box(false);
        const drawn = yield* pixelsOf({ views: ["below"], styles: ["cage"] });

        expect(lit(drawn, isBlue, 20, 180)).toBeGreaterThan(100);
      }).pipe(Effect.provide(makeBench().layer))
  );

  it.effect("the reference picture, where its origin and scale put it", () => {
    const data = new Uint8Array(100 * 100 * 3).fill(120);

    for (let place = 0; place < 100 * 100; place += 1) {
      if (place % 100 > 75) {
        data.set([230, 40, 40], place * 3);
      }
    }

    const side = encode({
      width: 100,
      height: 100,
      data,
      channels: 3,
      depth: 8,
    });

    return Effect.gen(function* plate() {
      yield* openModel({ mirror: false, levels: 0 });
      yield* loadReferences({
        plates: [
          { view: "front", file: "side.png", origin: [50, 50], mmPerPixel: 1 },
        ],
      });
      const shown = yield* pixelsOf({ views: ["front"], styles: ["cage"] });

      expect(lit(shown, isRed, 155, 180)).toBeGreaterThan(2000);
      expect(lit(shown, isRed, 20, 145)).toBe(0);
    }).pipe(Effect.provide(makeBench(new Map([["side.png", side]])).layer));
  });
});

const pickedAt = Effect.fnUntraced(function* pickedAt(pick: typeof Pick.Type) {
  yield* selectParts({ on: [pick] });
  const { model } = yield* (yield* Workbench).current();
  const { kind, ids } = model.selected;

  return {
    kind,
    points: verticesOf(topologyOf(model.cage), model.selected).map((vertex) =>
      positionOf(model.cage, vertex)
    ),
    count: ids.length,
  };
});

it.effect("each pick takes what it says", () =>
  Effect.gen(function* picks() {
    yield* box(false);

    const near = yield* pickedAt(
      Pick.cases.Near.make({ kind: "vertices", at: { x: 19, y: -9, z: 19 } })
    );

    const seen = yield* pickedAt(
      Pick.cases.Seen.make({
        kind: "faces",
        view: "front",
        at: { x: 10, z: 10 },
      })
    );

    const facing = yield* pickedAt(
      Pick.cases.Facing.make({ towards: "+z", degrees: 10 })
    );

    const within = yield* pickedAt(
      Pick.cases.Within.make({
        kind: "vertices",
        min: { x: 15 },
        max: { x: 25 },
      })
    );

    const loop = yield* pickedAt(
      Pick.cases.Loop.make({ at: { x: 10, y: -10, z: 0 } })
    );

    expect(near.points).toEqual([[20, -10, 20]]);
    expect(seen.count).toBe(1);
    expect(seen.points.every((point) => point[1] === -10)).toBe(true);
    expect(facing.count).toBe(2);
    expect(facing.points.every((point) => point[2] === 20)).toBe(true);
    expect(within.count).toBe(6);
    expect(within.points.every((point) => point[0] === 20)).toBe(true);
    expect(loop).toMatchObject({ kind: "edges", count: 6 });
  }).pipe(Effect.provide(makeBench().layer))
);

const hosted = Effect.fnUntraced(
  function* hosted<A, E>(
    story: (
      folder: string
    ) => Effect.Effect<A, E, Workbench | FileSystem.FileSystem | Path.Path>
  ) {
    const files = yield* FileSystem.FileSystem;
    const folder = yield* files.makeTempDirectoryScoped();

    yield* story(folder).pipe(
      Effect.provide(
        Workbench.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              fakeEngine().layer,
              soloLedger,
              benchFilesLayer({ pictures: folder, models: folder })
            )
          )
        )
      )
    );
  },
  Effect.scoped,
  Effect.provide(NodeServices.layer)
);

it.effect(
  "files: every move is kept, nothing is overwritten unasked, and the old one stays",
  () =>
    hosted((folder) =>
      Effect.gen(function* kept() {
        const disk = yield* FileSystem.FileSystem;

        yield* box(false);
        const first = yield* disk.readFileString(`${folder}/autosave.json`);

        yield* moveParts({
          on: [Pick.cases.All.make({ kind: "vertices" })],
          by: { z: 1 },
          picture: false,
        });
        expect(yield* disk.readFileString(`${folder}/autosave.json`)).not.toBe(
          first
        );

        yield* saveModel({ name: "part" });
        const saved = yield* disk.readFileString(`${folder}/part.json`);
        const drawing = yield* disk.readFileString(`${folder}/part.obj`);

        const corners = drawing
          .split("\n")
          .filter((line) => line.startsWith("f "))
          .flatMap((line) => line.split(" ").slice(1).map(Number));

        expect(Math.min(...corners)).toBe(1);
        expect(Math.max(...corners)).toBe(
          drawing.split("\n").filter((line) => line.startsWith("v ")).length
        );
        expect((yield* Effect.flip(saveModel({ name: "part" })))._tag).toBe(
          "NameTaken"
        );
        expect(yield* disk.readFileString(`${folder}/part.json`)).toBe(saved);

        yield* moveParts({
          on: [Pick.cases.All.make({ kind: "vertices" })],
          by: { z: 1 },
          picture: false,
        });
        yield* saveModel({ name: "part", replace: true });
        const [old = ""] = yield* disk.readDirectory(`${folder}/earlier`);

        expect(yield* disk.readFileString(`${folder}/earlier/${old}`)).toBe(
          saved
        );
      })
    )
);

it.effect("files: a picture is a name in the host's folder, never a path", () =>
  hosted((folder) =>
    Effect.gen(function* paths() {
      const disk = yield* FileSystem.FileSystem;

      yield* disk.makeDirectory(`${folder}/deeper`);
      yield* disk.writeFile(`${folder}/deeper/secret.png`, new Uint8Array(4));
      const { files } = yield* Workbench;

      for (const name of ["deeper/secret.png", "../secret.png", "/etc/x.png"]) {
        expect((yield* Effect.flip(files.readPicture(name)))._tag).toBe(
          "BadPicture"
        );
      }
    })
  )
);

it.effect("a move whose autosave fails still lands, and says so", () => {
  const bench = makeBench();

  return Effect.gen(function* unsaved() {
    yield* box(false);
    bench.files.state.full = true;

    const reply = yield* moveParts({
      on: [Pick.cases.All.make({ kind: "vertices" })],
      by: { z: 1 },
      picture: false,
    });

    expect(reply.revision).toBe(3);
    expect(reply.notes.join(" ")).toContain("autosave");
  }).pipe(Effect.provide(bench.layer));
});

it.effect(
  "opening a whole model with the mirror on keeps his left half once",
  () => {
    const bench = makeBench();

    return Effect.gen(function* opened() {
      yield* box(false);
      yield* saveModel({ name: "whole" });
      yield* openModel({ name: "whole", mirror: true, levels: 0 });

      const { model } = yield* (yield* Workbench).current();

      expect(model.mirror).toBe(true);
      expect(model.cage.faces).toHaveLength(8);
      expect(Math.min(...model.cage.positions.map(([x]) => x))).toBe(0);
      expect((yield* checkModel({})).verdict).toContain("Clean");
    }).pipe(Effect.provide(bench.layer));
  }
);

it.effect(
  "a picture can't win on an axis it doesn't show, or when it isn't loaded",
  () => {
    const grey = encode({
      width: 20,
      height: 20,
      data: new Uint8Array(20 * 20 * 3).fill(120),
      channels: 3,
      depth: 8,
    });

    return Effect.gen(function* trust() {
      const front = {
        view: "front",
        file: "front.png",
        origin: [10, 10],
        mmPerPixel: 1,
      } as const;

      yield* loadReferences({ plates: [front] });

      const absent = yield* Effect.flip(
        loadReferences({ trust: [{ axis: "z", view: "left" }] })
      );

      const blind = yield* Effect.flip(
        loadReferences({ trust: [{ axis: "y", view: "front" }] })
      );

      expect(absent.message).toContain("isn't loaded");
      expect(blind.message).toContain("can't show y");
      yield* loadReferences({ trust: [{ axis: "x", view: "front" }] });
    }).pipe(Effect.provide(makeBench(new Map([["front.png", grey]])).layer));
  }
);
