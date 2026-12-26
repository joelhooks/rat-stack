import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { decode } from "fast-png";

import type { SavedPart } from "../src/part.js";
import { Pick } from "../src/select.js";
import { bent, movesOf, settledWeights } from "../src/skin.js";
import { item } from "../src/vector.js";
import type { Vec3 } from "../src/vector.js";
import { crew, crewed, pipeAt } from "./crew.js";

const at = (x: number, y: number, z: number) => [
  1,
  0,
  0,
  0,
  0,
  1,
  0,
  0,
  0,
  0,
  1,
  0,
  x,
  y,
  z,
  1,
];

const joints = [
  { name: "root", parent: null, rest: at(0, 0, -12) },
  { name: "bend", parent: "root", rest: at(0, 0, 0) },
  { name: "tip", parent: "bend", rest: at(0, 0, 10) },
];

const near = (point: Vec3, wanted: Vec3) => {
  for (const [axis, value] of wanted.entries()) {
    expect(item(point, axis)).toBeCloseTo(value, 9);
  }
};

const move = (
  pose: Parameters<typeof movesOf>[1],
  joint: string,
  point: Vec3
) =>
  item(
    bent(
      [point],
      ["1.0"],
      new Map([["1.0", [[joint, 1]]]]),
      movesOf(joints, pose)
    ),
    0
  );

it("a pose turns each joint about its own axes, x then z then y, and carries the joints after it", () => {
  near(move({}, "tip", [3, 4, 12]), [3, 4, 12]);
  near(move({ bend: { turn: { x: 90 } } }, "bend", [0, 0, 5]), [0, -5, 0]);
  near(move({ bend: { turn: { y: 90 } } }, "bend", [0, 0, 5]), [5, 0, 0]);
  near(move({ bend: { turn: { z: 90 } } }, "bend", [5, 0, 0]), [0, 5, 0]);
  near(move({ bend: { turn: { x: 90 } } }, "tip", [0, 0, 12]), [0, -12, 0]);
  near(move({ bend: { turn: { x: 90 } } }, "root", [0, 0, 5]), [0, 0, 5]);
  near(
    move({ bend: { turn: { x: 90, z: 90 } } }, "bend", [5, 0, 0]),
    [0, 0, 5]
  );
  near(
    move({ bend: { turn: { y: 90, z: 90 } } }, "bend", [5, 0, 0]),
    [0, 0, -5]
  );
  near(move({ bend: { local: at(0, 0, 13) } }, "tip", [0, 0, 10]), [0, 0, 11]);
});

it("half a pull goes halfway", () => {
  const [halfway = [9, 9, 9]] = bent(
    [[0, 0, 5]],
    ["1.0"],
    new Map([
      [
        "1.0",
        [
          ["root", 0.5],
          ["bend", 0.5],
        ],
      ],
    ]),
    movesOf(joints, { bend: { turn: { x: 90 } } })
  );

  near(halfway, [0, -2.5, 2.5]);
});

it("a new point blends the pulls beside it, by how near each neighbour is", () => {
  const settled = settledWeights(
    {
      cage: {
        positions: [
          [0, 0, 0],
          [1, 0, 0],
          [4, 0, 0],
          [4, 1, 0],
          [1, 1, 0],
          [0, 1, 0],
        ],
        faces: [
          [0, 1, 4, 5],
          [1, 2, 3, 4],
        ],
      },
      points: ["1.0", "2.0", "1.1", "1.2", "2.1", "1.3"],
      faces: ["1.0", "1.1"],
      twins: new Map(),
    },
    new Map([
      ["1.0", [["a", 1]]],
      ["1.3", [["a", 1]]],
      ["1.1", [["b", 1]]],
      ["1.2", [["b", 1]]],
    ])
  );

  const fresh = new Map(settled.get("2.0"));

  expect(fresh.get("a")).toBeCloseTo(0.75, 5);
  expect(fresh.get("b")).toBeCloseTo(0.25, 5);
});

it("a new point keeps the four strongest pulls, adding up to 1", () => {
  const around = ["a", "b", "c", "d", "e", "f"].map(
    (joint, place) => [`1.${place}`, [[joint, 1]]] as const
  );

  const ring = around.map((_, place): Vec3 => {
    const angle = (place * Math.PI) / 3;

    return [Math.cos(angle) * (place + 1), Math.sin(angle) * (place + 1), 0];
  });

  const settled = settledWeights(
    {
      cage: {
        positions: [...ring, [0, 0, 0]],
        faces: around.map((_, place) => [place, (place + 1) % 6, 6]),
      },
      points: [...around.map(([id]) => id), "2.0"],
      faces: around.map((_, place) => `1.${place}`),
      twins: new Map(),
    },
    new Map(around)
  );

  const pulls = settled.get("2.0") ?? [];
  let total = 0;

  for (const [, share] of pulls) {
    total += share;
  }

  expect(pulls.map(([joint]) => joint)).toEqual(["a", "b", "c", "d"]);
  expect(total).toBeCloseTo(1, 12);
});

const redIn = (picture: Uint8Array = new Uint8Array()) => {
  const { data, channels } = decode(picture);
  let red = 0;

  for (let cell = 0; cell < data.length; cell += channels) {
    if ((data[cell] ?? 0) - (data[cell + 1] ?? 0) > 60) {
      red += 1;
    }
  }

  return red;
};

const decodeSaid = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      parts: Schema.Array(
        Schema.Struct({
          part: Schema.String,
          by: Schema.String,
          points: Schema.Int,
          unweighted: Schema.Int,
          needsLook: Schema.Int,
          approvedBy: Schema.NullOr(Schema.String),
          because: Schema.Array(Schema.String),
          seamsApart: Schema.Array(
            Schema.Struct({ with: Schema.String, points: Schema.Int })
          ),
        })
      ),
    })
  )
);

const skinned = Effect.gen(function* skinned() {
  const team = yield* crew;
  const { director, ann, bea } = team;

  const put = Effect.fnUntraced(function* put(
    who: typeof ann,
    part: string,
    share: (z: number) => number,
    extra: { readonly made_on?: number } = {}
  ) {
    const saved = yield* who.saved(part);
    const { ids = [], verts = [] } = saved ?? {};

    const file: typeof SavedPart.Type = {
      units: "mm",
      verts: [],
      faces: [],
      weights: Object.fromEntries(
        ids.map((id, vertex) => {
          const pull = share(item(item(verts, vertex), 2));

          return [
            id,
            pull === 1 || pull === 0
              ? [[pull === 1 ? "bend" : "root", 1] as const]
              : [["bend", pull] as const, ["root", 1 - pull] as const],
          ];
        })
      ),
    };

    who.models.set(`${part}-weights`, file);

    return yield* who.call("box_put_weights", {
      name: `${part}-weights`,
      ...extra,
    });
  });

  const list = bea
    .must("box_weights", {})
    .pipe(Effect.flatMap(({ said }) => decodeSaid(said)));

  yield* director.must("box_put_skeleton", { joints });

  return { ...team, put, list };
});

const ramp = (z: number) => Math.min(1, Math.max(0, z / 12 + 0.5));

it.effect(
  "weights go in and come out exactly, for each part, and only for joints that exist",
  () =>
    crewed(
      Effect.gen(function* inAndOut() {
        const { ann, put, list } = yield* skinned;

        expect((yield* put(ann, "upper", ramp)).refused).toBe(false);
        expect((yield* ann.saved("upper"))?.weights).toEqual(
          ann.models.get("upper-weights")?.weights
        );
        expect((yield* list).parts).toMatchObject([
          {
            part: "upper",
            by: "team/ann",
            points: 32,
            unweighted: 0,
            needsLook: 0,
          },
        ]);

        ann.models.set("odd", {
          units: "mm",
          verts: [],
          faces: [],
          weights: { "1.0": [["elbow", 1]] },
        });
        expect(
          (yield* ann.call("box_put_weights", { name: "odd" })).said
        ).toContain("no such joint");
        ann.models.set("odd", {
          units: "mm",
          verts: [],
          faces: [],
          weights: { "2.0": [["bend", 0.9]] },
        });
        expect(
          (yield* ann.call("box_put_weights", { name: "odd" })).said
        ).toContain("add up to 0.9");
      })
    )
);

it.effect(
  "moving points or a joint marks what they pull, until its owner has looked at a pose",
  () =>
    crewed(
      Effect.gen(function* marks() {
        const { director, ann, bea, put, list } = yield* skinned;
        const needs = list.pipe(Effect.map(({ parts }) => parts[0]?.needsLook));

        yield* put(ann, "upper", ramp, { made_on: 3 });
        expect(yield* needs).toBe(0);
        yield* bea.must("box_open", { part: "upper" });
        yield* bea.must("box_move", {
          on: [
            Pick.cases.Near.make({
              kind: "vertices",
              at: { x: 5, y: 0, z: 12 },
            }),
          ],
          by: { x: 1 },
          picture: false,
        });
        expect(yield* needs).toBe(4);
        expect((yield* list).parts[0]?.because).toEqual([
          "version 6, team/bea",
        ]);

        const blind = yield* ann.call("box_judge_weights", {
          verdict: "still_right",
        });

        expect(blind.said).toContain("look at a pose first");
        yield* ann.must("box_look", { pose: { bend: { turn: { x: 30 } } } });
        yield* ann.must("box_judge_weights", { verdict: "still_right" });
        expect(yield* needs).toBe(0);

        yield* director.must("box_put_skeleton", {
          joints: joints.map((joint) =>
            joint.name === "bend" ? { ...joint, rest: at(0, 0, 1) } : joint
          ),
        });
        expect(yield* needs).toBe(32);
        yield* director.must("box_undo", { picture: false });
        expect(yield* needs).toBe(0);
      })
    )
);

it.effect("weights are claimed, undone and approved like any other layer", () =>
  crewed(
    Effect.gen(function* layers() {
      const { director, ann, bea, put, list } = yield* skinned;

      yield* put(ann, "upper", ramp);
      yield* ann.must("box_claim", { region: "upper weights", weights: true });
      yield* bea.must("box_open", { part: "upper" });
      expect((yield* put(bea, "upper", () => 1)).said).toContain("team/ann");
      yield* bea.must("box_move", {
        on: [
          Pick.cases.Near.make({ kind: "vertices", at: { x: 5, y: 0, z: 8 } }),
        ],
        by: { x: 0.01 },
        picture: false,
      });

      const before = (yield* ann.saved("upper"))?.weights;

      yield* put(ann, "upper", () => 1);
      yield* ann.must("box_undo", { picture: false });
      expect((yield* ann.saved("upper"))?.weights).toEqual(before);

      yield* director.must("box_open", { part: "upper" });
      yield* director.must("box_look", { pose: {} });
      yield* director.must("box_judge_weights", { verdict: "approve" });
      expect((yield* put(ann, "upper", () => 1)).said).toContain("approved");
      expect((yield* list).parts[0]?.approvedBy).toBe("team/director");
    })
  )
);

it.effect(
  "a seam whose two sides pull differently is said, before it opens in a pose",
  () =>
    crewed(
      Effect.gen(function* seams() {
        const { ann, bea, put, list } = yield* skinned;

        yield* put(ann, "upper", ramp);
        expect(
          (yield* bea.must("box_look", { around: true, pose: {} })).said
        ).toContain("they have no weights: lower");
        yield* put(bea, "lower", () => 0);
        expect((yield* list).parts.map(({ seamsApart }) => seamsApart)).toEqual(
          [[{ with: "lower", points: 8 }], [{ with: "upper", points: 8 }]]
        );
        yield* put(bea, "lower", () => 0.3);
        expect((yield* list).parts[0]?.seamsApart).toEqual([
          { with: "lower", points: 8 },
        ]);
        yield* put(bea, "lower", ramp);
        expect((yield* list).parts.map(({ seamsApart }) => seamsApart)).toEqual(
          [[], []]
        );

        const look = yield* bea.must("box_look", {
          around: true,
          pose: { bend: { turn: { x: 45 } } },
        });

        expect(look.said).toContain("isn't the final deformation");
        expect(pipeAt(6, 0).verts).toHaveLength(32);
      })
    )
);

it.effect(
  "a joint's influence is coloured, and a joint nobody has is refused",
  () =>
    crewed(
      Effect.gen(function* influence() {
        const { ann, put } = yield* skinned;

        yield* put(ann, "upper", ramp);

        const cold = yield* ann.must("box_look", {
          around: true,
          influence: "tip",
        });

        const warm = yield* ann.must("box_look", {
          around: true,
          influence: "bend",
        });

        expect(cold.said).toContain("0 points follow it, the strongest by 0.");
        expect(warm.said).toContain("32 points follow it, the strongest by 1.");
        expect(redIn(cold.picture)).toBe(0);
        expect(redIn(warm.picture)).toBeGreaterThan(200);
        expect(
          (yield* ann.call("box_look", { influence: "elbow" })).said
        ).toContain("no joint elbow");
      })
    )
);
