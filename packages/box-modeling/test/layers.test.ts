import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import type { SavedPart } from "../src/part.js";
import { Pick } from "../src/select.js";
import { Primitive } from "../src/shapes.js";
import type { Pulls } from "../src/skin.js";
import { item } from "../src/vector.js";
import type { Vec3 } from "../src/vector.js";
import { agentIn, bare, crew, crewed, openFolder } from "./crew.js";

type Shares = typeof Pulls.Type;

const quiet = { picture: false } as const;

const place = (x: number, y: number, z: number) => [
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
  { name: "root", parent: null, rest: place(0, 0, -12) },
  { name: "bend", parent: "root", rest: place(0, 0, 0) },
  { name: "tip", parent: "bend", rest: place(0, 0, 10) },
];

const lifted = joints.map((joint) =>
  joint.name === "bend" ? { ...joint, rest: place(0, 0, 3) } : joint
);

const near = (z: number, x = 5) => [
  Pick.cases.Near.make({ kind: "vertices", at: { x, y: 0, z } }),
];

const sideAt = (z: number) => [
  Pick.cases.Near.make({ kind: "faces", at: { x: 5, y: 2, z } }),
];

const push = (on: ReturnType<typeof near>, by: number) => ({
  on,
  by: { x: by },
  ...quiet,
});

const Said = Schema.fromJsonString(
  Schema.Struct({
    parts: Schema.Array(
      Schema.Struct({
        part: Schema.NullOr(Schema.String),
        points: Schema.Int,
        unweighted: Schema.Int,
        blended: Schema.Int,
        needsLook: Schema.Int,
        seamsApart: Schema.Array(
          Schema.Struct({
            with: Schema.String,
            points: Schema.Int,
            theyHaveIt: Schema.Boolean,
          })
        ),
      })
    ),
  })
);

type Agent = Effect.Success<ReturnType<typeof agentIn>>;

const listed = Effect.fnUntraced(function* listed({ must }: Agent) {
  const { said } = yield* must("box_weights", {});
  const { parts } = yield* Schema.decodeEffect(Said)(said);

  return parts;
});

const put = Effect.fnUntraced(function* put(
  who: Agent,
  part: string,
  share: (id: string, at: Vec3) => Shares,
  extra: {
    readonly made_on?: number;
    readonly keep_others?: boolean;
    readonly replaces?: number;
  } = {},
  only?: readonly string[]
) {
  const { ids: names = [], verts = [] } = (yield* who.saved(part)) ?? {};

  who.models.set("skin", {
    units: "mm",
    verts: [],
    faces: [],
    weights: Object.fromEntries(
      names.flatMap((id, vertex) =>
        only?.includes(id) === false
          ? []
          : [[id, share(id, item(verts, vertex))] as const]
      )
    ),
  });

  return yield* who.call("box_put_weights", { name: "skin", ...extra });
});

const bend: () => Shares = () => [["bend", 1]];

const twoJoints: () => Shares = () => [
  ["bend", 0.5],
  ["root", 0.5],
];

const twice: () => Shares = () => [
  ["bend", 0.5],
  ["bend", 0.5],
];

const armOf = (side: "L" | "R"): Shares => [[`arm.${side}`, 1]];

const tip: () => Shares = () => [["tip", 1]];

const together = Effect.gen(function* together() {
  const team = yield* crew;

  yield* team.bea.must("box_open", { part: "upper" });
  yield* team.director.must("box_put_skeleton", { joints });

  return team;
});

const newest = (part: typeof SavedPart.Type | undefined) => {
  const last = part?.ids?.at(-1)?.split(".")[0] ?? "";

  return (part?.ids ?? []).filter((id) => id.startsWith(`${last}.`));
};

it.effect("undo stops at a morph or weights put on what it would remove", () =>
  crewed(
    Effect.gen(function* under() {
      const { ann, bea } = yield* together;

      yield* ann.must("box_extrude", {
        on: sideAt(10),
        by: { x: 3 },
        ...quiet,
      });

      const fresh = newest(yield* bea.saved("upper"));

      yield* bea.must("box_put_morph", {
        morph: "knob",
        offsets: fresh.map((id) => ({ id, by: [0, 0, 1] })),
        ...quiet,
      });
      expect((yield* ann.call("box_undo", quiet)).said).toContain(
        "team/bea has built on it"
      );
      yield* bea.must("box_undo", quiet);
      expect((yield* put(bea, "upper", bend)).refused).toBe(false);
      expect((yield* ann.call("box_undo", quiet)).said).toContain(
        "team/bea has built on it"
      );
      yield* bea.must("box_undo", quiet);
      yield* ann.must("box_undo", quiet);
    })
  )
);

it.effect("a checkpoint doesn't take points from under somebody's morph", () =>
  crewed(
    Effect.gen(function* back() {
      const { ann, bea } = yield* together;

      yield* ann.must("box_checkpoint", { name: "c" });
      yield* ann.must("box_extrude", {
        on: sideAt(10),
        by: { x: 3 },
        ...quiet,
      });

      const [id = ""] = newest(yield* bea.saved("upper"));

      yield* bea.must("box_put_morph", {
        morph: "knob",
        offsets: [{ id, by: [0, 0, 1] }],
        ...quiet,
      });

      const gone = yield* ann.call("box_undo", { to: "c", ...quiet });

      expect(gone.refused).toBe(true);
      expect(gone.said).toContain("the morph upper/knob");
    })
  )
);

it.effect("a refused move names the lock, whoever's it is", () =>
  crewed(
    Effect.gen(function* names() {
      const { ann, bea } = yield* together;

      yield* bea.must("box_name", {
        name: "eye",
        on: near(12),
        as: "group",
        lock: true,
        ...quiet,
      });
      expect((yield* ann.call("box_move", push(near(12), 1))).said).toContain(
        'are locked, by "eye"'
      );
    })
  )
);

it.effect("undo doesn't move a point that somebody has locked since", () =>
  crewed(
    Effect.gen(function* locked() {
      const { ann, bea } = yield* together;

      yield* ann.must("box_move", push(near(12), 1));
      yield* bea.must("box_name", {
        name: "eye",
        on: near(12, 6),
        as: "group",
        lock: true,
        ...quiet,
      });
      expect((yield* ann.call("box_undo", quiet)).said).toContain("team/bea");
    })
  )
);

it.effect("a file doesn't move points in a name somebody else has locked", () =>
  crewed(
    Effect.gen(function* file() {
      const { director, ann, bea } = yield* together;

      const lock = {
        name: "eye",
        on: near(12),
        as: "group",
        lock: true,
        ...quiet,
      };

      yield* bea.must("box_name", lock);

      const before = yield* ann.saved("upper");
      const [eye = 0] = before?.groups?.eye ?? [];

      const moved = (who: Agent) => {
        const part = before ?? expect.unreachable();

        who.models.set("mine", {
          ...part,
          verts: part.verts.map((at, vertex) =>
            vertex === eye ? [9, 9, 9] : at
          ),
        });

        return who.call("box_put_mesh", { name: "mine", ...quiet });
      };

      expect((yield* moved(ann)).said).toContain("is locked by team/bea");
      yield* ann.must("box_name", { ...lock, on: [...near(12), ...near(8)] });
      expect((yield* moved(ann)).said).toContain("is locked by team/bea");
      yield* ann.must("box_undo", quiet);
      expect((yield* moved(ann)).said).toContain("is locked by team/bea");
      yield* ann.must("box_extrude", {
        on: sideAt(10),
        by: { x: 3 },
        ...quiet,
      });
      yield* ann.must("box_undo", quiet);
      expect((yield* moved(ann)).said).toContain("is locked by team/bea");
      expect((yield* moved(bea)).refused).toBe(false);
      yield* bea.must("box_undo", quiet);
      yield* director.must("box_open", { part: "upper" });
      expect((yield* moved(director)).refused).toBe(false);
    })
  )
);

it.effect("weights never follow a joint the skeleton has lost", () =>
  crewed(
    Effect.gen(function* boneless() {
      const { director, ann, bea } = yield* crew;

      yield* bea.must("box_open", { part: "upper" });
      yield* ann.must("box_put_skeleton", { joints });
      yield* put(bea, "upper", tip);
      expect((yield* ann.call("box_undo", quiet)).said).toContain("team/bea");
      expect(
        (yield* director.call("box_put_skeleton", {
          joints: joints.slice(0, 2),
        })).said
      ).toContain("points still follow tip");

      yield* put(bea, "upper", bend);
      yield* director.must("box_put_skeleton", {
        made_on: 4,
        joints: joints.slice(0, 2),
      });
      expect((yield* bea.call("box_undo", quiet)).said).toContain(
        "team/director"
      );
    })
  )
);

it.effect("older weights and morphs don't replace somebody's newer ones", () =>
  crewed(
    Effect.gen(function* older() {
      const { ann, bea } = yield* together;

      yield* put(ann, "upper", bend);
      yield* ann.must("box_save", { name: "mine" });
      yield* put(bea, "upper", tip, { replaces: 5 });

      const [id = ""] = (yield* ann.saved("upper"))?.ids ?? [];

      const smile = (by: number) => ({
        morph: "smile",
        offsets: [{ id, by: [0, 0, by] }],
        ...quiet,
      });

      expect(
        (yield* ann.call("box_put_weights", { name: "mine" })).said
      ).toContain("team/bea got there first");
      expect((yield* ann.saved("upper"))?.weights?.[id]).toEqual(tip());
      expect(
        (yield* ann.call("box_put_weights", { name: "mine", replaces: 6 }))
          .refused
      ).toBe(false);
      yield* bea.must("box_put_morph", smile(1));
      expect(
        (yield* ann.call("box_put_morph", { ...smile(2), made_on: 3 })).said
      ).toContain("the morph upper/smile");
      expect(
        (yield* ann.call("box_put_weights", { name: "mine", made_on: 99 })).said
      ).toContain("only at version");
    })
  )
);

it.effect("weights are marked by what happened since they were made", () =>
  crewed(
    Effect.gen(function* marks() {
      const { director, ann, bea } = yield* together;
      const needs = listed(ann).pipe(Effect.map(([one]) => one?.needsLook));

      yield* put(ann, "upper", bend);
      yield* ann.must("box_save", { name: "mine" });
      yield* director.must("box_put_skeleton", { joints: lifted });
      expect(yield* needs).toBe(32);
      yield* put(ann, "upper", twoJoints);
      expect(yield* needs).toBe(0);
      yield* ann.must("box_undo", quiet);
      expect(yield* needs).toBe(32);
      yield* ann.must("box_put_weights", { name: "mine" });
      expect(yield* needs).toBe(32);

      yield* ann.must("box_look", { pose: { bend: { turn: { x: 20 } } } });
      yield* ann.must("box_judge_weights", { verdict: "still_right" });
      expect(yield* needs).toBe(0);
      yield* ann.must("box_save", { name: "mine", replace: true });
      yield* bea.must("box_move", push(near(12), 1));
      yield* ann.must("box_put_weights", { name: "mine" });
      expect(yield* needs).toBeGreaterThan(0);
    })
  )
);

it.effect("the first weights keep the version they were made on", () =>
  crewed(
    Effect.gen(function* first() {
      const { ann, bea } = yield* together;

      yield* bea.must("box_move", push(near(12), 1));
      yield* put(ann, "upper", bend, { made_on: 4 });

      const [one] = yield* listed(ann);

      expect(one?.needsLook).toBeGreaterThan(0);
    })
  )
);

it.effect(
  "weights for one point leave the others blended, and say how many",
  () =>
    crewed(
      Effect.gen(function* some() {
        const { ann } = yield* together;

        yield* put(ann, "upper", bend);
        yield* ann.must("box_extrude", {
          on: sideAt(10),
          by: { x: 3 },
          ...quiet,
        });
        yield* ann.must("box_extrude", {
          on: sideAt(6),
          by: { x: 3 },
          ...quiet,
        });

        const [one = "", ...rest] = newest(
          yield* ann.saved("upper")
        ).toReversed();

        const single = yield* put(ann, "upper", tip, { keep_others: true }, [
          one,
        ]);

        expect(single.said).toContain('"unweighted":0,"blended":7');

        const { weights = {} } = (yield* ann.saved("upper")) ?? {};

        expect(weights[one]).toEqual(tip());
        expect(rest.every((id) => weights[id] !== undefined)).toBe(true);

        const whole = yield* put(ann, "upper", tip, {}, [one]);

        expect(whole.said).toContain('"blended":39');
      })
    )
);

it.effect(
  "what box_save writes, box_put_weights takes back, whatever was deleted",
  () =>
    crewed(
      Effect.gen(function* deleted() {
        const { director, ann } = yield* together;

        yield* put(ann, "upper", (_, at) => (at[2] > 11 ? tip() : bend()));
        yield* ann.must("box_remove", {
          on: [
            Pick.cases.Within.make({
              kind: "faces",
              min: { x: -9, y: -9, z: 7 },
              max: { x: 9, y: 9, z: 13 },
            }),
          ],
          how: "delete",
          ...quiet,
        });
        yield* ann.must("box_save", { name: "again" });
        expect(
          Object.keys(ann.models.get("again")?.weights ?? {})
        ).toHaveLength(24);
        yield* director.must("box_put_skeleton", {
          joints: joints.slice(0, 2),
        });
        yield* ann.must("box_put_weights", { name: "again" });
        expect(
          (yield* ann.call("box_undo", { steps: 2, ...quiet })).said
        ).toContain("team/director");
      })
    )
);

const alone = Effect.gen(function* alone() {
  const ann = yield* agentIn(yield* openFolder, "team/ann", "member");

  yield* ann.must("box_open", { mirror: true, levels: 0 });
  yield* ann.must("box_add", {
    form: Primitive.cases.Box.make({ size: { x: 4, y: 4, z: 4 } }),
    ...quiet,
  });

  return ann;
});

it.effect(
  "turning the mirror off keeps what the other side had of its own",
  () =>
    crewed(
      Effect.gen(function* sides() {
        const ann = yield* alone;

        yield* ann.must("box_put_skeleton", {
          joints: [
            ...joints,
            { name: "arm.L", parent: "root", rest: place(4, 0, 0) },
            { name: "arm.R", parent: "root", rest: place(-4, 0, 0) },
          ],
        });
        yield* ann.must("box_save", { name: "half" });

        const { ids: names = [], verts = [] } = ann.models.get("half") ?? {};

        const off = names.filter((_, vertex) => (verts[vertex]?.[0] ?? 0) > 0);

        ann.models.set("skin", {
          units: "mm",
          verts: [],
          faces: [],
          weights: Object.fromEntries([
            ...names.map((id) => [id, armOf("L")] as const),
            ...off.map((id) => [`${id}R`, armOf("R")] as const),
          ]),
        });
        yield* ann.must("box_put_weights", { name: "skin" });

        const [first = ""] = off;

        yield* ann.must("box_put_morph", {
          morph: "wink",
          offsets: [{ id: `${first}R`, by: [0, 0, 3] }],
          ...quiet,
        });
        yield* ann.must("box_mirror", { mirror: false, ...quiet });
        yield* ann.must("box_save", { name: "whole" });

        const whole = ann.models.get("whole");

        const right = (whole?.ids ?? []).filter(
          (_, vertex) => (whole?.verts[vertex]?.[0] ?? 0) < 0
        );

        expect(right).toHaveLength(off.length);
        expect(right.map((id) => whole?.weights?.[id])).toEqual(
          off.map(() => [["arm.R", 1]])
        );
        expect((yield* ann.must("box_morphs", {})).said).toContain(
          '"needsLook":1'
        );
        expect(
          (yield* ann.call("box_mirror", { mirror: true, ...quiet })).said
        ).toContain("throw away what they do");
        yield* ann.must("box_undo", quiet);
        yield* ann.must("box_save", { name: "again" });
        expect(bare(ann.models.get("again")).weights?.[`${first}R`]).toEqual([
          ["arm.R", 1],
        ]);
      })
    )
);

it.effect("a checkpoint or an undo never turns somebody's mirror round", () =>
  crewed(
    Effect.gen(function* mirrored() {
      const file = yield* openFolder;
      const ann = yield* agentIn(file, "team/ann", "member");
      const bea = yield* agentIn(file, "team/bea", "member");

      yield* ann.must("box_open", { mirror: false, levels: 0 });
      yield* ann.must("box_add", {
        form: Primitive.cases.Box.make({ size: { x: 4, y: 4, z: 4 } }),
        at: { x: 3 },
        ...quiet,
      });
      yield* bea.must("box_open", {});
      yield* ann.must("box_checkpoint", { name: "c" });
      yield* bea.must("box_mirror", { mirror: true, ...quiet });
      expect(
        (yield* ann.call("box_undo", { to: "c", ...quiet })).said
      ).toContain("the model's settings");

      yield* bea.must("box_undo", quiet);
      yield* ann.must("box_mirror", { mirror: true, ...quiet });
      yield* bea.must("box_move", push(near(2, 5), 1));
      yield* ann.must("box_move", push(near(2, 6), 1));
      yield* ann.must("box_undo", quiet);
      expect((yield* ann.call("box_undo", quiet)).said).toContain("team/bea");
    })
  )
);

it.effect(
  "you can take back your own cut across a seam, and go back over it",
  () =>
    crewed(
      Effect.gen(function* cut() {
        const { ann } = yield* crew;
        const loop = { at: { x: 4.6, y: 2, z: 0 }, ...quiet };

        yield* ann.must("box_checkpoint", { name: "c" });
        yield* ann.must("box_cut", loop);
        yield* ann.must("box_undo", quiet);
        yield* ann.must("box_cut", loop);
        yield* ann.must("box_undo", { to: "c", ...quiet });
        expect((yield* ann.saved("upper"))?.verts).toHaveLength(32);
      })
    )
);

it.effect("a change its author took back doesn't stand in anybody's way", () =>
  crewed(
    Effect.gen(function* tookBack() {
      const { ann, bea } = yield* together;

      yield* ann.must("box_checkpoint", { name: "c" });
      yield* bea.must("box_move", push(near(12), 1));
      yield* bea.must("box_undo", quiet);
      yield* ann.must("box_move", push(near(12), 2));
      yield* ann.must("box_undo", { to: "c", ...quiet });
    })
  )
);

it.effect("joining an empty model changes nothing about it", () =>
  crewed(
    Effect.gen(function* joins() {
      const file = yield* openFolder;
      const ann = yield* agentIn(file, "team/ann", "member");
      const bea = yield* agentIn(file, "team/bea", "member");

      yield* ann.must("box_open", { mirror: false, levels: 0 });
      expect((yield* bea.must("box_open", {})).said).toContain("Joined pipe");
      yield* ann.must("box_add", {
        form: Primitive.cases.Box.make({ size: { x: 4, y: 4, z: 4 } }),
        ...quiet,
      });
      yield* ann.must("box_save", { name: "box" });
      expect(ann.models.get("box")?.mirror).toBe(false);
    })
  )
);

it.effect("weights come in with a part and go out with every part", () =>
  crewed(
    Effect.gen(function* travels() {
      const ann = yield* alone;

      yield* ann.must("box_put_skeleton", { joints });
      yield* ann.must("box_save", { name: "bones" });
      ann.models.set("skin", {
        units: "mm",
        verts: [],
        faces: [],
        weights: Object.fromEntries(
          (ann.models.get("bones")?.ids ?? []).map((id) => [id, bend()])
        ),
      });
      yield* ann.must("box_put_weights", { name: "skin" });
      yield* ann.must("box_save", { name: "all", every_part: true });
      expect(ann.models.get("all")?.weights).toBeDefined();

      yield* ann.must("box_import", { name: "all", part: "twin", ...quiet });
      expect(
        (yield* listed(ann)).find(({ part }) => part === "twin")
      ).toMatchObject({ unweighted: 0, blended: 0 });
      yield* ann.must("box_save", { name: "each", every_part: true });
      expect(ann.models.get("each-in-no-part")?.weights).toBeDefined();

      const { director } = yield* crew;

      director.models.set("all", ann.models.get("all") ?? expect.unreachable());
      expect(
        (yield* director.must("box_import", {
          name: "all",
          part: "twin",
          ...quiet,
        })).said
      ).toContain("Its weights were left out");
    })
  )
);

it.effect("impossible joints and poses are refused by name", () =>
  crewed(
    Effect.gen(function* impossible() {
      const { ann } = yield* together;
      const flat = Array.from({ length: 16 }, () => 0);
      const squashed = flat.map((_, at) => (at === 15 ? 1 : 0));
      const sideways = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 5, 0, 0, 0, 1];

      for (const rest of [flat, squashed, sideways]) {
        const { said } = yield* ann.call("box_put_skeleton", {
          joints: [{ name: "odd", parent: null, rest }],
        });

        expect(said).toContain("the rest matrix of odd isn't a placement");
      }

      yield* put(ann, "upper", bend);
      expect(
        (yield* ann.call("box_look", { pose: { bend: { local: flat } } })).said
      ).toContain("the matrix for bend");
      expect(
        (yield* ann.call("box_put_skeleton", {
          joints: [...joints, item(joints, 0)],
        })).said
      ).toContain("root is in it twice");
    })
  )
);

it.effect("wrong weights are refused by name", () =>
  crewed(
    Effect.gen(function* wrong() {
      const { ann } = yield* together;

      expect((yield* put(ann, "upper", twice)).said).toContain(
        "names a joint twice"
      );
      ann.models.set("odd", {
        units: "mm",
        verts: [],
        faces: [],
        weights: { "9.9": bend() },
      });
      expect(
        (yield* ann.call("box_put_weights", { name: "odd" })).said
      ).toContain("there is no point 9.9");
    })
  )
);

it.effect("the director can't approve what has changed since they looked", () =>
  crewed(
    Effect.gen(function* approves() {
      const { director, ann, bea } = yield* together;

      yield* put(ann, "upper", bend);

      const [id = ""] = (yield* ann.saved("upper"))?.ids ?? [];

      yield* ann.must("box_put_morph", {
        morph: "smile",
        offsets: [{ id, by: [0, 0, 1] }],
        ...quiet,
      });
      yield* director.must("box_open", { part: "upper" });

      const seen = Effect.gen(function* seen() {
        yield* director.must("box_look", { mix: { smile: 1 } });
        yield* director.must("box_look", { pose: {} });
      });

      const refused = Effect.gen(function* refused() {
        const weights = yield* director.call("box_judge_weights", {
          verdict: "approve",
        });

        return weights.refused;
      });

      yield* seen;
      yield* bea.must("box_remove", {
        on: sideAt(10),
        how: "delete",
        ...quiet,
      });
      expect(
        (yield* director.call("box_judge_morph", {
          morph: "smile",
          verdict: "approve",
        })).said
      ).toContain("team/bea changed it");
      expect(yield* refused).toBe(true);
      yield* seen;
      yield* director.must("box_put_skeleton", { joints: lifted });
      expect(yield* refused).toBe(true);
      yield* seen;
      expect(yield* refused).toBe(false);
    })
  )
);

it.effect("a picture of a joint's pull isn't a look at the morph", () =>
  crewed(
    Effect.gen(function* heat() {
      const { ann, bea, join } = yield* together;
      const judge = yield* join("team/judge", "director", ["left"]);

      yield* put(ann, "upper", bend);

      const [id = ""] = (yield* ann.saved("upper"))?.ids ?? [];

      yield* bea.must("box_put_morph", {
        morph: "smile",
        offsets: [{ id, by: [0, 0, 1] }],
        ...quiet,
      });
      yield* judge.must("box_open", { part: "upper" });

      for (const mix of [{}, { smile: 1 }]) {
        yield* judge.must("box_look", {
          mix,
          influence: "bend",
          views: ["left"],
        });
      }

      expect(
        (yield* judge.call("box_judge_morph", {
          morph: "smile",
          verdict: "approve",
        })).said
      ).toContain("still to look at");
    })
  )
);

it.effect("a pose shows the whole model, and blended points too", () =>
  crewed(
    Effect.gen(function* poses() {
      const ann = yield* alone;

      yield* ann.must("box_put_skeleton", { joints });
      yield* ann.must("box_save", { name: "bones" });

      const [id = ""] = ann.models.get("bones")?.ids ?? [];

      ann.models.set("skin", {
        units: "mm",
        verts: [],
        faces: [],
        weights: { [id]: bend() },
      });
      yield* ann.must("box_put_weights", { name: "skin" });

      const shift = { bend: { local: place(40, 0, 12) } };

      const [plain, around, turned] = yield* Effect.all([
        ann.must("box_look", { pose: {}, styles: ["solid"] }),
        ann.must("box_look", { pose: {}, around: true, styles: ["solid"] }),
        ann.must("box_look", {
          pose: shift,
          styles: ["solid"],
          focus: { at: { x: 0, y: 0, z: 0 }, width: 20 },
        }),
      ]);

      const blank = yield* ann.must("box_look", {
        pose: {},
        styles: ["solid"],
        focus: { at: { x: 500, y: 0, z: 0 }, width: 20 },
      });

      expect(around.picture?.length).toBe(plain.picture?.length);
      expect(turned.picture?.length ?? 0).toBeLessThan(
        (blank.picture?.length ?? 0) * 1.6
      );
    })
  )
);

it.effect("a seam whose neighbour has no weights is said", () =>
  crewed(
    Effect.gen(function* halves() {
      const { ann } = yield* together;

      yield* put(ann, "upper", bend);
      expect((yield* listed(ann))[0]?.seamsApart).toEqual([
        { with: "lower", points: 8, theyHaveIt: false },
      ]);
    })
  )
);

it.effect(
  "a part that was taken back can't be worked in, or brought back by mistake",
  () =>
    crewed(
      Effect.gen(function* taken() {
        const { director, bea } = yield* crew;

        yield* director.must("box_import", {
          name: "upper",
          part: "spare",
          mirror: false,
          ...quiet,
        });
        yield* bea.must("box_open", { part: "spare" });
        yield* director.must("box_undo", quiet);
        expect(
          (yield* bea.call("box_checkpoint", { name: "c" })).said
        ).toContain("has been taken out of the model");
      })
    )
);

it.effect("claiming weights that don't exist yet says so plainly", () =>
  crewed(
    Effect.gen(function* none() {
      const { ann } = yield* crew;

      expect(
        (yield* ann.call("box_claim", {
          region: "skin",
          on: near(12),
          weights: true,
        })).said
      ).toContain("upper has no weights yet");
    })
  )
);
