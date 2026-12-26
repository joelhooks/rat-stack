import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { settledOffsets } from "../src/morph.js";
import { Pick } from "../src/select.js";
import { build, halfOf, Primitive } from "../src/shapes.js";
import { item } from "../src/vector.js";
import { agentIn, bare, crew, crewed, openFolder } from "./crew.js";

const half =
  halfOf(
    build(
      Primitive.cases.Box.make({
        size: { x: 40, y: 40, z: 40 },
        segments: { x: 4, y: 2, z: 2 },
      })
    )
  ) ?? expect.unreachable("a box has a half");

const Morphs = Schema.fromJsonString(
  Schema.Struct({
    morphs: Schema.Array(
      Schema.Struct({
        morph: Schema.String,
        by: Schema.String,
        points: Schema.Int,
        needsLook: Schema.Int,
        because: Schema.Array(Schema.String),
        approvedBy: Schema.NullOr(Schema.String),
        marked: Schema.optionalKey(
          Schema.Array(Schema.Struct({ id: Schema.String, why: Schema.String }))
        ),
      })
    ),
  })
);

const decodeMorphs = Schema.decodeUnknownEffect(Morphs);

const at = (x: number, y: number, z: number) => [
  Pick.cases.Near.make({ kind: "vertices", at: { x, y, z } }),
];

const studio = Effect.gen(function* studio() {
  const file = yield* openFolder;
  const director = yield* agentIn(file, "team/director", "director");
  const ann = yield* agentIn(file, "team/ann", "member");
  const bea = yield* agentIn(file, "team/bea", "member");

  director.models.set("box", {
    units: "mm",
    verts: half.positions,
    faces: half.faces,
    mirror: true,
  });
  yield* director.must("box_open", { mirror: false, levels: 0 });
  yield* director.must("box_import", {
    name: "box",
    part: "box",
    mirror: true,
    picture: false,
  });
  yield* ann.must("box_open", { part: "box", morph: "smirk" });
  yield* bea.must("box_open", { part: "box" });
  yield* director.must("box_open", { part: "box" });

  const morph = (points = false) =>
    bea.must("box_morphs", { points }).pipe(
      Effect.flatMap(({ said }) => decodeMorphs(said)),
      Effect.map(({ morphs }) => morphs[0])
    );

  return { director, ann, bea, morph };
});

it.effect(
  "a morph that moves a seam says so when the neighbour's half is missing or different",
  () =>
    crewed(
      Effect.gen(function* neighbours() {
        const { ann, bea, director } = yield* crew;

        const gaps = bea
          .must("box_morphs", {})
          .pipe(
            Effect.map(
              ({ said }) => /"mm":[^,]+,"theyHaveIt":\w+/u.exec(said)?.[0]
            )
          );

        const lift = {
          on: [Pick.cases.Named.make({ name: "joint" })],
          by: { z: 2 },
          picture: false,
        };

        yield* director.must("box_who", {});
        yield* ann.must("box_open", { part: "upper", morph: "open" });
        yield* ann.must("box_move", lift);
        expect(yield* gaps).toBe('"mm":2,"theyHaveIt":false');

        yield* bea.must("box_open", { part: "lower", morph: "open" });
        yield* bea.must("box_move", { ...lift, by: { z: 1.5 } });
        expect(yield* gaps).toBe('"mm":0.5,"theyHaveIt":true');

        yield* bea.must("box_move", { ...lift, by: { z: 0.5 } });
        expect(yield* gaps).toBe('"mm":0,"theyHaveIt":true');
      })
    )
);

const push = (x: number, by: number) => ({
  on: at(x, -20, 20),
  by: { z: by },
  picture: false,
});

it.effect(
  "a morph moves one side only, and the part itself stays as it is",
  () =>
    crewed(
      Effect.gen(function* oneSide() {
        const { ann, bea, morph } = yield* studio;
        const before = yield* bea.saved("box");

        yield* ann.must("box_move", push(-20, 5));
        yield* ann.must("box_move", push(-10, 2));

        expect(yield* morph()).toMatchObject({
          morph: "smirk",
          by: "team/ann",
          points: 2,
          needsLook: 0,
        });
        expect(bare(yield* bea.saved("box"))).toEqual(bare(before));

        yield* ann.must("box_undo", { picture: false });
        expect(yield* morph()).toMatchObject({ points: 1 });

        const cut = yield* ann.call("box_remove", {
          how: "delete",
          on: [
            Pick.cases.Near.make({
              kind: "faces",
              at: { x: 10, y: -20, z: 10 },
            }),
          ],
          picture: false,
        });

        expect(cut.refused).toBe(true);
        expect(cut.said).toContain("only moves points");
      })
    )
);

it.effect(
  "a change underneath marks the morph and names who did it, until its owner has looked",
  () =>
    crewed(
      Effect.gen(function* marks() {
        const { ann, bea, morph } = yield* studio;

        yield* ann.must("box_move", push(-20, 5));
        yield* bea.must("box_move", {
          on: [Pick.cases.All.make({ kind: "vertices" })],
          by: { z: 3 },
          picture: false,
        });
        expect(yield* morph()).toMatchObject({ needsLook: 0 });

        const under = yield* bea.must("box_move", push(20, 1));

        expect(under.said).toContain("box/smirk (1 points, team/ann's)");
        expect(yield* morph(true)).toMatchObject({
          needsLook: 1,
          because: ["version 5, team/bea"],
          marked: [{ why: "moved" }],
        });

        const blind = yield* bea.call("box_judge_morph", {
          morph: "smirk",
          verdict: "still_right",
        });

        expect(blind.said).toContain("look at it first");
        yield* ann.must("box_move", push(-20, 1));
        expect(yield* morph()).toMatchObject({ needsLook: 1 });
        yield* ann.must("box_look", {});
        yield* ann.must("box_judge_morph", {
          morph: "smirk",
          verdict: "still_right",
        });
        expect(yield* morph()).toMatchObject({ needsLook: 0 });

        yield* bea.must("box_undo", { picture: false });
        expect(yield* morph()).toMatchObject({ needsLook: 1 });
      })
    )
);

it.effect("taking a change back takes back its marks", () =>
  crewed(
    Effect.gen(function* back() {
      const { ann, bea, morph } = yield* studio;

      yield* ann.must("box_move", push(20, 5));
      yield* bea.must("box_move", push(20, 1));
      expect(yield* morph()).toMatchObject({ needsLook: 1 });
      yield* bea.must("box_undo", { picture: false });
      expect(yield* morph()).toMatchObject({ needsLook: 0 });
    })
  )
);

it.effect(
  "an approved morph changes only after it's reopened with a reason",
  () =>
    crewed(
      Effect.gen(function* approved() {
        const { director, ann, bea, morph } = yield* studio;
        const mix = { mix: { smirk: 1 } };

        yield* ann.must("box_move", push(-20, 5));
        yield* bea.must("box_look", mix);

        const early = yield* bea.call("box_judge_morph", {
          morph: "smirk",
          verdict: "approve",
        });

        expect(early.said).toContain("the director");
        yield* director.must("box_look", mix);
        yield* director.must("box_judge_morph", {
          morph: "smirk",
          verdict: "approve",
        });

        const late = yield* ann.call("box_move", push(-20, 1));

        expect(late.said).toContain("approved by team/director");
        yield* bea.must("box_look", mix);

        const unsaid = yield* ann.call("box_judge_morph", {
          morph: "smirk",
          verdict: "reopen",
        });

        expect(unsaid.said).toContain("say why");
        yield* ann.must("box_judge_morph", {
          morph: "smirk",
          verdict: "reopen",
          why: "The corner is too high.",
        });
        yield* ann.must("box_move", push(-20, 1));
        expect(yield* morph()).toMatchObject({ approvedBy: null });
      })
    )
);

it.effect(
  "a claimed morph stops others, while the part under it stays open",
  () =>
    crewed(
      Effect.gen(function* claimed() {
        const { ann, bea } = yield* studio;

        yield* ann.must("box_move", push(-20, 5));
        yield* ann.must("box_claim", { region: "smirk" });
        yield* bea.must("box_move", push(10, 1));
        yield* bea.must("box_open", { part: "box", morph: "smirk" });

        const walled = yield* bea.call("box_move", push(-10, 1));

        expect(walled.refused).toBe(true);
        expect(walled.said).toContain("team/ann");
        yield* bea.must("box_open", { part: "box", morph: "frown" });
        yield* bea.must("box_move", push(-10, 1));
      })
    )
);

it.effect(
  "offsets go in as they are, marked from the version they were made on",
  () =>
    crewed(
      Effect.gen(function* put() {
        const { ann, bea, morph } = yield* studio;

        yield* bea.must("box_move", push(20, 1));

        const { ids = [] } = (yield* bea.saved("box")) ?? {};
        const offsets = ids.map((id) => ({ id, by: [0, 1, 0] }));

        yield* ann.must("box_put_morph", {
          morph: "wide",
          offsets,
          made_on: 2,
          picture: false,
        });

        const wide = yield* morph();

        expect(wide).toMatchObject({ morph: "wide", points: ids.length });
        expect(wide?.needsLook).toBeGreaterThan(0);

        const stranger = yield* ann.call("box_put_morph", {
          morph: "wide",
          offsets: [{ id: "9.9", by: [0, 1, 0] }],
        });

        expect(stranger.said).toContain("no point 9.9");
      })
    )
);

it.effect(
  "with views to go through, each part is approved only after all of them, in order, on rest and the morph alone",
  () =>
    crewed(
      Effect.gen(function* reviewed() {
        const { ann, bea, join } = yield* crew;

        const judge = yield* join("team/judge", "director", [
          "left",
          "front",
          "below",
        ]);

        const lift = {
          on: [Pick.cases.Named.make({ name: "joint" })],
          by: { z: 2 },
          picture: false,
        };

        const parts = ["upper", "lower"];

        const inOrder = {
          around: true,
          parts,
          views: ["left", "front", "below"],
        };

        const smile = { ...inOrder, mix: { smile: 1 } };

        const approve = (part: string) =>
          judge.call("box_judge_morph", {
            morph: "smile",
            part,
            verdict: "approve",
          });

        yield* ann.must("box_open", { part: "upper", morph: "smile" });
        yield* ann.must("box_move", lift);
        yield* bea.must("box_open", { part: "lower", morph: "smile" });
        yield* bea.must("box_move", lift);
        yield* judge.must("box_open", {});

        yield* judge.must("box_look", {
          ...smile,
          views: ["below", "front", "left"],
        });
        expect((yield* approve("upper")).said).toContain(
          "the rest pose from left, then front, then below; and smile from front, then below"
        );

        yield* judge.must("box_look", inOrder);
        yield* judge.must("box_look", { ...smile, mix: { smile: 0.5 } });
        expect((yield* approve("upper")).said).toContain("smile from front");

        yield* judge.must("box_look", smile);
        expect((yield* approve("upper")).refused).toBe(false);

        yield* bea.must("box_open", { part: "lower" });
        yield* bea.must("box_move", {
          on: [
            Pick.cases.Near.make({
              kind: "vertices",
              at: { x: 5, y: 0, z: -12 },
            }),
          ],
          by: { x: 0.5 },
          picture: false,
        });

        const stale = yield* approve("lower");

        expect(stale.refused).toBe(true);
        expect(stale.said).toContain("since lower last changed");
        yield* judge.must("box_look", inOrder);
        yield* judge.must("box_look", smile);
        expect((yield* approve("lower")).refused).toBe(false);
      })
    )
);

const grid = 5;

const flowing = (x: number): readonly [number, number, number] => [
  0.1 * x,
  0.2 * x + 1,
  -0.05 * x,
];

it("points cut in under a morph take its movement from the points around them", () => {
  const spots = Array.from({ length: grid * grid }, (_, place) => ({
    x: (place % grid) * 2 + (place % grid === 2 ? 0.7 : 0),
    y: Math.floor(place / grid) * 3,
    fresh: place % grid === 2 || place % grid === 3,
  }));

  const points = spots.map(({ fresh }, place) => `${fresh ? 9 : 1}.${place}`);

  const faces = spots.flatMap((_, place) =>
    place % grid < grid - 1 && place < grid * (grid - 1)
      ? [[place, place + 1, place + grid + 1, place + grid]]
      : []
  );

  const stored = new Map(
    spots.flatMap(({ x, fresh }, place) =>
      fresh ? [] : [[item(points, place), flowing(x)] as const]
    )
  );

  const settled = settledOffsets(
    {
      cage: { positions: spots.map(({ x, y }) => [x, y, 0] as const), faces },
      points,
      faces: faces.map((_, place) => `1.${place}`),
      twins: new Map(),
    },
    stored
  );

  for (const [place, { x, fresh }] of spots.entries()) {
    if (fresh) {
      const got = settled.get(item(points, place)) ?? [9, 9, 9];

      for (const [axis, want] of flowing(x).entries()) {
        expect(item(got, axis)).toBeCloseTo(want, 4);
      }
    }
  }

  expect(
    settledOffsets(
      {
        cage: { positions: [], faces: [] },
        points: [],
        faces: [],
        twins: new Map(),
      },
      stored
    )
  ).toBe(stored);
});

it.effect(
  "a re-cut part goes in as a file: old points keep their names, and shapes carry over",
  () =>
    crewed(
      Effect.gen(function* recut() {
        const { ann, bea, director, morph } = yield* studio;
        const before = yield* bea.saved("box");
        const { ids = [], verts = [], faces = [] } = before ?? {};
        const [first = [], ...others] = faces;
        const corners = first.map((vertex) => item(verts, vertex));

        const middle = [0, 1, 2].map(
          (axis) =>
            corners.reduce((sum, corner) => sum + item(corner, axis), 0) /
            corners.length
        );

        const inner = corners.map(([x, y, z]): [number, number, number] => [
          (x + item(middle, 0)) / 2,
          (y + item(middle, 1)) / 2,
          (z + item(middle, 2)) / 2,
        ]);

        const size = verts.length;

        yield* ann.must("box_put_morph", {
          morph: "lift",
          offsets: ids.map((id) => ({ id, by: [0, 0, 2] })),
          picture: false,
        });
        bea.models.set("recut", {
          units: "mm",
          verts: [...verts, ...inner],
          faces: [
            ...others,
            inner.map((_, corner) => size + corner),
            ...first.map((vertex, corner) => {
              const next = (corner + 1) % first.length;

              return [vertex, item(first, next), size + next, size + corner];
            }),
          ],
          ids: [...ids, ...inner.map(() => "new")],
          groups: { inner: inner.map((_, corner) => size + corner) },
        });
        expect(
          (yield* bea.call("box_put_mesh", { name: "recut" })).said
        ).toContain("which version");

        const put = yield* bea.must("box_put_mesh", {
          name: "recut",
          made_on: before?.version ?? 0,
          picture: false,
        });

        expect(put.said).toContain("4 points added, 0 removed");
        const after = yield* bea.saved("box");

        expect(after?.ids?.slice(0, size)).toEqual(ids);
        expect(after?.verts.slice(0, size)).toEqual(verts);
        expect(after?.groups?.inner).toHaveLength(4);
        expect(yield* morph()).toMatchObject({ points: size + 8 });

        yield* bea.must("box_undo", { picture: false });
        expect(bare(yield* bea.saved("box"))).toEqual(bare(before));

        bea.models.set("broken", {
          units: "mm",
          verts,
          faces: [...faces, item(faces, 1).toReversed()],
          ids,
        });
        expect(
          (yield* bea.call("box_put_mesh", {
            name: "broken",
            made_on: before?.version ?? 0,
          })).said
        ).toContain("3 or more faces");
        expect(director).toBeDefined();
      })
    )
);
