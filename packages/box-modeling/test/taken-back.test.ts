import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { Pick } from "../src/select.js";
import { Primitive } from "../src/shapes.js";
import type { Pulls } from "../src/skin.js";
import { agentIn, crew, crewed, openFolder } from "./crew.js";

type Agent = Effect.Success<ReturnType<typeof agentIn>>;

const quiet = { picture: false } as const;

const place = (z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, z, 1];

const joints = [
  { name: "root", parent: null, rest: place(-12) },
  { name: "bend", parent: "root", rest: place(0) },
];

const longer = [...joints, { name: "tip", parent: "bend", rest: place(10) }];

const near = (z: number, x = 5) => [
  Pick.cases.Near.make({ kind: "vertices", at: { x, y: 0, z } }),
];

const only = (id: string) => [
  Pick.cases.Ids.make({ kind: "vertices", ids: [id] }),
];

const box = (x: number) => ({
  form: Primitive.cases.Box.make({ size: { x: 4, y: 4, z: 4 } }),
  at: { x },
  ...quiet,
});

const eye = (lock: boolean) => ({
  name: "eye",
  on: near(12),
  as: "group",
  lock,
  ...quiet,
});

const smile = (id: string, by: number, morph = "smile") => ({
  morph,
  offsets: [{ id, by: [0, 0, by] }],
  ...quiet,
});

const together = Effect.gen(function* together() {
  const team = yield* crew;

  yield* team.bea.must("box_open", { part: "upper" });

  return team;
});

const topOf = Effect.fnUntraced(function* topOf(who: Agent, name: string) {
  const part = yield* who.saved(name);
  const { ids = [], verts = [] } = part ?? {};
  const spot = verts.findIndex(([x, , z]) => x > 4.9 && z > 11);

  return { id: ids[spot] ?? "", x: verts[spot]?.[0] ?? Number.NaN };
});

const weigh = Effect.fnUntraced(function* weigh(
  who: Agent,
  joint: string,
  extra: {
    readonly made_on?: number;
    readonly replaces?: number;
    readonly keep_others?: boolean;
  } = {},
  ids?: readonly string[]
) {
  const all = ids ?? (yield* who.saved("upper"))?.ids ?? [];

  const weights: Readonly<Record<string, typeof Pulls.Type>> =
    Object.fromEntries(all.map((id) => [id, [[joint, 1]] as const]));

  who.models.set("skin", { units: "mm", verts: [], faces: [], weights });

  return yield* who.call("box_put_weights", { name: "skin", ...extra });
});

const mirrored = Effect.gen(function* mirrored() {
  const file = yield* openFolder;
  const ann = yield* agentIn(file, "team/ann", "member");
  const bea = yield* agentIn(file, "team/bea", "member");

  yield* ann.must("box_open", { mirror: false, levels: 0 });
  yield* bea.must("box_open", {});
  yield* ann.must("box_add", box(4));
  yield* ann.must("box_put_skeleton", { joints });

  const right = Effect.gen(function* right() {
    yield* bea.must("box_save", { name: "seen", replace: true });

    const { ids = [], verts = [] } = bea.models.get("seen") ?? {};

    return ids.filter((_, spot) => (verts[spot]?.[0] ?? 0) > 5.9);
  });

  return { ann, bea, right };
});

it.effect.each(["morph", "weights"] as const)(
  "undo doesn't take the right side from under somebody's %s",
  (layer) =>
    crewed(
      Effect.gen(function* rightSide() {
        const { ann, bea, right } = yield* mirrored;

        yield* ann.must("box_mirror", { mirror: true, ...quiet });

        const [first = "", second = ""] = (yield* right).map((id) => `${id}R`);

        const landed =
          layer === "morph"
            ? yield* bea.call("box_put_morph", smile(first, 1))
            : yield* weigh(bea, "bend", { keep_others: true }, [first, second]);

        expect(landed.refused, landed.said).toBe(false);

        const undone = yield* ann.call("box_undo", quiet);

        expect(undone.refused).toBe(true);
        expect(undone.said).toContain("team/bea has built on it");

        yield* bea.must("box_undo", quiet);
        yield* ann.must("box_undo", quiet);
      })
    )
);

it.effect("a left-side morph doesn't stop the mirror from going back", () =>
  crewed(
    Effect.gen(function* leftSide() {
      const { ann, bea, right } = yield* mirrored;

      yield* ann.must("box_mirror", { mirror: true, ...quiet });

      const [id = ""] = yield* right;

      yield* bea.must("box_put_morph", smile(id, 1));
      yield* ann.must("box_undo", quiet);
    })
  )
);

it.effect("undo doesn't remove points from under a right-side morph", () =>
  crewed(
    Effect.gen(function* underRight() {
      const { ann, bea, right } = yield* mirrored;

      yield* ann.must("box_mirror", { mirror: true, ...quiet });

      const old = new Set(yield* right);

      yield* ann.must("box_add", box(12));

      const fresh = (yield* right).find((id) => !old.has(id)) ?? "";

      yield* bea.must("box_put_morph", smile(`${fresh}R`, 1));

      const undone = yield* ann.call("box_undo", quiet);

      expect(undone.refused).toBe(true);
      expect(undone.said).toContain("team/bea");
    })
  )
);

it.effect.each(["name", "morph", "weights", "skeleton"] as const)(
  "a first %s that was taken back is nobody's",
  (what) =>
    crewed(
      Effect.gen(function* first() {
        const { director, ann, bea } = yield* together;
        const { id } = yield* topOf(ann, "upper");

        if (what !== "skeleton") {
          yield* director.must("box_put_skeleton", { joints });
        }

        const make = (who: Agent) =>
          ({
            name: () => who.call("box_name", eye(false)),
            morph: () => who.call("box_put_morph", smile(id, 1)),
            weights: () => weigh(who, "bend"),
            skeleton: () => who.call("box_put_skeleton", { joints }),
          })[what]();

        yield* ann.must("box_checkpoint", { name: "c" });

        const theirs = yield* make(bea);

        expect(theirs.refused, theirs.said).toBe(false);
        yield* bea.must("box_undo", quiet);

        const mine = yield* make(ann);

        expect(mine.refused, mine.said).toBe(false);
        yield* ann.must("box_undo", { to: "c", ...quiet });
      })
    )
);

it.effect("a morph that was taken back doesn't hold a part in place", () =>
  crewed(
    Effect.gen(function* held() {
      const { director, bea } = yield* together;

      yield* director.must("box_import", {
        name: "upper",
        part: "spare",
        mirror: false,
        ...quiet,
      });
      yield* bea.must("box_open", { part: "spare" });

      const { id } = yield* topOf(bea, "spare");

      yield* bea.must("box_put_morph", smile(id, 1));
      expect((yield* director.call("box_undo", quiet)).said).toContain(
        "team/bea"
      );
      yield* bea.must("box_undo", quiet);
      yield* director.must("box_undo", quiet);
    })
  )
);

it.effect.each([
  "straight away",
  "after a nudge",
  "withdrawn twice",
  "two moves, two undos",
] as const)("going back never brings back what somebody withdrew: %s", (when) =>
  crewed(
    Effect.gen(function* withdrawn() {
      const { ann, bea } = yield* together;
      const { id } = yield* topOf(ann, "upper");
      const on = only(id);

      if (when === "two moves, two undos") {
        yield* bea.must("box_move", { on, by: { x: 1 }, ...quiet });
      }

      yield* bea.must("box_move", { on, by: { x: 3 }, ...quiet });
      yield* ann.must("box_checkpoint", { name: "c" });
      yield* ann.must("box_save", { name: "mine" });
      yield* bea.must("box_undo", quiet);

      if (when === "after a nudge") {
        yield* ann.must("box_move", { on, by: { y: 0.1 }, ...quiet });
      }

      if (when === "two moves, two undos") {
        yield* bea.must("box_undo", quiet);
      }

      if (when === "withdrawn twice") {
        yield* bea.must("box_move", { on, by: { x: 2 }, ...quiet });
        yield* bea.must("box_undo", quiet);
      }

      for (const back of [
        ann.call("box_undo", { to: "c", ...quiet }),
        ann.call("box_put_mesh", { name: "mine", ...quiet }),
      ]) {
        const { refused, said } = yield* back;

        expect(refused).toBe(true);
        expect(said).toContain("team/bea");
        expect((yield* topOf(ann, "upper")).x).toBeCloseTo(5);
      }
    })
  )
);

it.effect("a move is remembered however often the point moves after it", () =>
  crewed(
    Effect.gen(function* longAgo() {
      const { ann, bea } = yield* together;
      const on = only((yield* topOf(ann, "upper")).id);

      const often = Effect.gen(function* often() {
        for (let count = 0; count < 15; count += 1) {
          yield* ann.must("box_move", { on, by: { y: 0.1 }, ...quiet });
        }
      });

      yield* ann.must("box_checkpoint", { name: "c" });
      yield* often;
      yield* ann.must("box_undo", { to: "c", ...quiet });
      yield* bea.must("box_move", { on, by: { x: 3 }, ...quiet });
      yield* often;

      const back = yield* ann.call("box_undo", { to: "c", ...quiet });

      expect(back.refused).toBe(true);
      expect(back.said).toContain("team/bea got there first");
    })
  )
);

it.effect("nobody's layer is replaced without a word about its version", () =>
  crewed(
    Effect.gen(function* unversioned() {
      const { director, ann, bea } = yield* together;
      const { id } = yield* topOf(ann, "upper");
      const asks = "doesn't say which version it was made on";

      yield* director.must("box_put_skeleton", { joints });

      const bones = yield* ann.call("box_put_skeleton", { joints: longer });

      expect(bones.refused).toBe(true);
      expect(bones.said).toContain(asks);
      yield* director.must("box_put_skeleton", { joints: longer });
      expect(
        (yield* ann.call("box_put_skeleton", { joints, made_on: 4 })).said
      ).toContain("team/director got there first");
      expect(
        (yield* ann.call("box_put_skeleton", { joints, made_on: 99 })).said
      ).toContain("only at version");
      expect(
        (yield* ann.call("box_put_morph", { ...smile(id, 2), made_on: 99 }))
          .said
      ).toContain("only at version");
      yield* ann.must("box_put_skeleton", { joints: longer, made_on: 5 });

      yield* weigh(bea, "bend");
      yield* bea.must("box_put_morph", smile(id, 1));
      expect((yield* weigh(ann, "root")).said).toContain(asks);
      expect((yield* ann.call("box_put_morph", smile(id, 2))).said).toContain(
        asks
      );
      expect((yield* weigh(ann, "root", { replaces: 99 })).said).toContain(
        "only at version"
      );
      expect((yield* ann.saved("upper"))?.weights?.[id]).toEqual([["bend", 1]]);

      yield* bea.must("box_put_morph", smile(id, 3));
      expect((yield* weigh(bea, "tip")).refused).toBe(false);
      expect((yield* weigh(ann, "root", { replaces: 10 })).refused).toBe(false);
      yield* ann.must("box_put_morph", { ...smile(id, 2), replaces: 10 });
    })
  )
);

it.effect("a file without names leaves everybody's names and locks alone", () =>
  crewed(
    Effect.gen(function* nameless() {
      const { ann, bea } = yield* together;

      yield* bea.must("box_name", eye(true));

      const before = yield* ann.saved("upper");

      const { groups, rings, locked, ...rest } = before ?? {
        units: "mm" as const,
        verts: [],
        faces: [],
      };

      expect(locked).toContain("eye");
      ann.models.set("mine", rest);
      yield* ann.must("box_put_mesh", { name: "mine", ...quiet });

      const after = yield* bea.saved("upper");

      expect([after?.groups, after?.rings, after?.locked]).toEqual([
        groups,
        rings,
        locked,
      ]);
      expect(
        (yield* ann.call("box_move", {
          on: near(12),
          by: { x: 1 },
          ...quiet,
        })).refused
      ).toBe(true);

      ann.models.set("mine", { ...after, ...rest, groups: {}, locked: [] });
      yield* ann.must("box_put_mesh", { name: "mine", made_on: 4, ...quiet });

      const last = yield* bea.saved("upper");

      expect(last?.groups ?? {}).not.toHaveProperty("eye");
      expect(last?.rings).toEqual(rings);
    })
  )
);

it.effect("a lock that comes back belongs to whoever held it", () =>
  crewed(
    Effect.gen(function* keeper() {
      const { ann, bea } = yield* together;

      const moved = Effect.fnUntraced(function* moved(who: Agent, by: number) {
        const part = yield* who.saved("upper");
        const [spot] = part?.groups?.eye ?? [];

        if (part === undefined) {
          return yield* Effect.die("nothing was saved");
        }

        who.models.set("mine", {
          ...part,
          verts: part.verts.map((vertex, index) =>
            index === spot ? [9, 9, by] : vertex
          ),
        });

        return yield* who.call("box_put_mesh", { name: "mine", ...quiet });
      });

      yield* bea.must("box_name", eye(true));
      yield* ann.must("box_checkpoint", { name: "c" });
      yield* ann.must("box_name", { name: "eye", lock: false, ...quiet });
      yield* ann.must("box_undo", { to: "c", ...quiet });

      expect((yield* moved(ann, 8)).said).toContain("is locked by team/bea");
      expect((yield* moved(bea, 9)).refused).toBe(false);

      yield* ann.must("box_name", { name: "eye", lock: false, ...quiet });
      yield* ann.must("box_name", { name: "eye", lock: true, ...quiet });
      expect((yield* moved(bea, 10)).said).toContain("is locked by team/ann");
    })
  )
);

it.effect("a cut that was taken back doesn't stop a seam from growing", () =>
  crewed(
    Effect.gen(function* grown() {
      const { director, ann } = yield* together;

      yield* ann.must("box_cut", { at: { x: 4.6, y: 2, z: 0 }, ...quiet });
      yield* ann.must("box_undo", quiet);
      yield* director.must("box_open", { part: "upper" });

      const { said } = yield* director.must("box_share_seam", {
        seam: "joint",
        add: true,
        on: near(12),
        sides: ["team/ann", "team/bea"],
      });

      expect(said).toContain("a seam of 33 points");
    })
  )
);

it.effect.each(["morph", "weights", "deleted face"] as const)(
  "going back to a checkpoint doesn't turn the mirror under somebody's %s",
  (what) =>
    crewed(
      Effect.gen(function* turnedBack() {
        const { ann, bea, right } = yield* mirrored;

        yield* ann.must("box_checkpoint", { name: "c" });
        yield* ann.must("box_mirror", { mirror: true, ...quiet });

        const ids = yield* right;
        const [first = ""] = ids;

        const landed = yield* {
          morph: () => bea.call("box_put_morph", smile(`${first}R`, 1)),
          weights: () =>
            weigh(bea, "bend", { keep_others: true }, [first, `${first}R`]),
          "deleted face": () =>
            bea.call("box_remove", {
              on: [Pick.cases.Near.make({ kind: "faces", at: { x: 6 } })],
              how: "delete",
              ...quiet,
            }),
        }[what]();

        expect(landed.refused, landed.said).toBe(false);

        for (const back of [{ to: "c" }, {}]) {
          const { refused, said } = yield* ann.call("box_undo", {
            ...back,
            ...quiet,
          });

          expect(refused).toBe(true);
          expect(said).toContain("team/bea");
        }
      })
    )
);

it.effect.each([
  "after changing one point",
  "after a put that was taken back",
  "after many of them",
] as const)("a layer stays somebody's %s", (when) =>
  crewed(
    Effect.gen(function* stays() {
      const { director, ann, bea } = yield* together;

      yield* director.must("box_put_skeleton", { joints });
      yield* weigh(bea, "bend");

      const [id = ""] = (yield* ann.saved("upper"))?.ids ?? [];

      if (when === "after changing one point") {
        yield* weigh(ann, "root", { keep_others: true, replaces: 5 }, [id]);
      }

      const rounds = {
        "after changing one point": 0,
        "after a put that was taken back": 1,
        "after many of them": 7,
      }[when];

      for (let count = 0; count < rounds; count += 1) {
        const put = yield* weigh(ann, "root", { replaces: 5 + count * 2 });

        expect(put.refused, put.said).toBe(false);
        yield* ann.must("box_undo", quiet);
      }

      const { refused, said } = yield* weigh(ann, "root");

      expect(refused).toBe(true);
      expect(said).toContain("which team/bea changed in version 5");
    })
  )
);

it.effect.each([
  "after another change was undone",
  "after somebody else held it",
  "after somebody else held it on another point",
] as const)("a lock goes back to whoever held it then, %s", (when) =>
  crewed(
    Effect.gen(function* heldThen() {
      const { ann, bea } = yield* together;

      yield* bea.must("box_name", eye(true));
      yield* ann.must("box_checkpoint", { name: "c" });
      yield* ann.must("box_name", { name: "eye", lock: false, ...quiet });

      if (when === "after another change was undone") {
        yield* ann.must("box_name", { ...eye(false), on: near(8) });
        yield* ann.must("box_undo", quiet);
      }

      if (when === "after somebody else held it") {
        yield* ann.must("box_name", { name: "eye", lock: true, ...quiet });
        yield* ann.must("box_name", { name: "eye", lock: false, ...quiet });
      }

      if (when === "after somebody else held it on another point") {
        yield* ann.must("box_name", { ...eye(true), on: near(8) });
      }

      yield* ann.must("box_undo", { to: "c", ...quiet });

      const part = yield* ann.saved("upper");
      const [spot] = part?.groups?.eye ?? [];

      ann.models.set("mine", {
        ...part,
        units: "mm",
        faces: part?.faces ?? [],
        verts: (part?.verts ?? []).map((vertex, index) =>
          index === spot ? [9, 9, 9] : vertex
        ),
      });

      const { said } = yield* ann.call("box_put_mesh", {
        name: "mine",
        ...quiet,
      });

      expect(said).toContain('"upper/eye" is locked by team/bea');
    })
  )
);

it.effect("a lock let go and taken back doesn't stop an older undo", () =>
  crewed(
    Effect.gen(function* letGo() {
      const { director, bea } = yield* together;

      yield* director.must("box_open", { part: "upper" });
      yield* bea.must("box_name", eye(true));

      const part = yield* director.saved("upper");
      const [spot] = part?.groups?.eye ?? [];

      director.models.set("mine", {
        ...part,
        units: "mm",
        faces: part?.faces ?? [],
        verts: (part?.verts ?? []).map((vertex, index) =>
          index === spot ? [6, 0, 12] : vertex
        ),
      });
      yield* director.must("box_put_mesh", { name: "mine", ...quiet });
      yield* bea.must("box_name", { name: "eye", lock: false, ...quiet });
      yield* bea.must("box_undo", quiet);
      yield* director.must("box_undo", quiet);
    })
  )
);

it.effect.each([true, false])(
  "an undo names who put a name on its points, not who edited it last: locked %s",
  (lock) =>
    crewed(
      Effect.gen(function* editedLast() {
        const { ann, bea } = yield* together;
        const { id } = yield* topOf(ann, "upper");

        const moved = lock
          ? yield* ann.must("box_move", {
              on: only(id),
              by: { x: 1 },
              ...quiet,
            })
          : yield* ann.must("box_extrude", {
              on: [
                Pick.cases.Near.make({
                  kind: "faces",
                  at: { x: 5, y: 2, z: 10 },
                }),
              ],
              by: { x: 3 },
              ...quiet,
            });

        expect(moved.refused).toBe(false);

        const on = lock ? only(id) : near(12, 9);

        yield* bea.must("box_name", { ...eye(lock), on });
        yield* ann.must("box_name", { ...eye(false), on: near(8) });
        yield* ann.must("box_undo", quiet);
        expect((yield* ann.call("box_undo", quiet)).said).toContain(
          "team/bea has built on it"
        );
      })
    )
);

it.effect("a few moves somebody took back don't stop a checkpoint", () =>
  crewed(
    Effect.gen(function* aFew() {
      const { ann, bea } = yield* together;
      const on = only((yield* topOf(ann, "upper")).id);

      yield* ann.must("box_checkpoint", { name: "c" });

      for (let count = 0; count < 5; count += 1) {
        yield* bea.must("box_move", { on, by: { x: 1 }, ...quiet });
        yield* bea.must("box_undo", quiet);
      }

      yield* ann.must("box_move", { on, by: { y: 1 }, ...quiet });
      yield* ann.must("box_undo", { to: "c", ...quiet });
    })
  )
);

it.effect("an undo that is refused names somebody else", () =>
  crewed(
    Effect.gen(function* inTurn() {
      const { ann, bea } = yield* together;
      const on = only((yield* topOf(ann, "upper")).id);

      for (const who of [ann, bea, ann]) {
        yield* who.must("box_move", { on, by: { x: 1 }, ...quiet });
      }

      yield* ann.must("box_undo", quiet);
      expect((yield* ann.call("box_undo", quiet)).said).toContain(
        'team/bea has built on it since ("Moved 1 vertices"'
      );
    })
  )
);

it.effect("a refused checkpoint says what does work, and it works", () =>
  crewed(
    Effect.gen(function* advised() {
      const { ann, bea } = yield* together;

      const push = (z: number, x = 5) => ({
        on: near(z, x),
        by: { x: 1 },
        ...quiet,
      });

      yield* ann.must("box_move", push(12, -5));
      yield* ann.must("box_checkpoint", { name: "c" });
      yield* ann.must("box_move", push(12));
      yield* bea.must("box_move", push(8));

      const back = yield* ann.call("box_undo", { to: "c", ...quiet });

      expect(back.said).toContain("`steps: 1`");
      expect(back.said).not.toContain("made_on");
      yield* ann.must("box_undo", { steps: 1, ...quiet });
      expect(
        (yield* ann.call("box_undo", { to: "c", ...quiet })).said
      ).toContain("You have made no moves since the checkpoint");
    })
  )
);

it.effect("a file says which names went with it", () =>
  crewed(
    Effect.gen(function* dropped() {
      const { ann, bea } = yield* together;

      yield* bea.must("box_name", eye(true));

      const part = yield* ann.saved("upper");

      ann.models.set("mine", {
        ...part,
        units: "mm",
        verts: part?.verts ?? [],
        faces: part?.faces ?? [],
        groups: { brow: [0] },
        locked: [],
      });

      const { said } = yield* ann.must("box_put_mesh", {
        name: "mine",
        ...quiet,
      });

      expect(said).toContain("eye (it was locked)");
      expect(said).toContain("joint.support (it was locked)");
      yield* ann.must("box_undo", quiet);

      const back = yield* bea.saved("upper");

      expect(back?.locked).toContain("eye");
      ann.models.set("mine", {
        ...back,
        units: "mm",
        verts: back?.verts ?? [],
        faces: back?.faces ?? [],
        groups: { ...back?.groups, eye: [] },
      });
      expect(
        (yield* ann.must("box_put_mesh", { name: "mine", ...quiet })).said
      ).toContain(
        'This changed which points these locked names hold: eye (no points now)"'
      );
    })
  )
);

it.effect("your own old point on a seam still needs both sides to go", () =>
  crewed(
    Effect.gen(function* oldPoint() {
      const file = yield* openFolder;
      const ann = yield* agentIn(file, "team/ann", "member");
      const director = yield* agentIn(file, "team/director", "director");

      yield* ann.must("box_open", { mirror: false, levels: 0 });
      yield* ann.must("box_import", {
        name: "upper",
        part: "upper",
        mirror: false,
        ...quiet,
      });
      yield* ann.must("box_open", { part: "upper" });
      yield* director.must("box_open", { part: "upper" });
      yield* director.must("box_share_seam", {
        seam: "rim",
        on: near(12),
        sides: ["team/ann", "team/bea"],
      });
      yield* ann.must("box_save", { name: "mine" });

      const part = ann.models.get("mine");

      const spot = (part?.verts ?? []).findIndex(
        ([x, , z]) => x > 4.9 && z > 11
      );

      const later = (vertex: number) => (vertex > spot ? vertex - 1 : vertex);

      ann.models.set("mine", {
        units: "mm",
        mirror: false,
        ...(part?.version === undefined
          ? undefined
          : { version: part.version }),
        ids: (part?.ids ?? []).filter((_, vertex) => vertex !== spot),
        verts: (part?.verts ?? []).filter((_, vertex) => vertex !== spot),
        faces: (part?.faces ?? [])
          .filter((face) => !face.includes(spot))
          .map((face) => face.map(later)),
      });

      const { refused, said } = yield* ann.call("box_put_mesh", {
        name: "mine",
        ...quiet,
      });

      expect(refused).toBe(true);
      expect(said).toContain('The seam "rim" moves only when both sides agree');
    })
  )
);

it.effect("an older file doesn't fill a hole somebody made since", () =>
  crewed(
    Effect.gen(function* oldHole() {
      const { ann, bea } = yield* together;

      const open = {
        on: [
          Pick.cases.Near.make({ kind: "faces", at: { x: 5, y: 2, z: 10 } }),
        ],
        how: "delete",
        ...quiet,
      };

      const faces = Effect.map(
        ann.saved("upper"),
        (part) => part?.faces.length
      );

      const hand = (made_on?: number) =>
        ann.call("box_put_mesh", {
          name: "mine",
          ...(made_on === undefined ? undefined : { made_on }),
          ...quiet,
        });

      yield* ann.must("box_save", { name: "mine" });
      yield* bea.must("box_remove", open);

      const { refused, said } = yield* hand();

      expect(refused).toBe(true);
      expect(said).toContain('team/bea got there first: "Deleted 1 faces"');
      expect(yield* faces).toBe(23);

      yield* bea.must("box_undo", quiet);
      expect((yield* hand()).refused).toBe(false);
      yield* bea.must("box_remove", open);
      expect((yield* hand(6)).refused).toBe(false);
      expect(yield* faces).toBe(24);
    })
  )
);

it.effect(
  "a file with points somebody removed says who, and what new does",
  () =>
    crewed(
      Effect.gen(function* removedPoints() {
        const { ann, bea } = yield* together;

        yield* ann.must("box_save", { name: "mine" });

        const file = ann.models.get("mine");

        const top = (file?.ids ?? []).filter(
          (_, vertex) => (file?.verts[vertex]?.[2] ?? 0) > 11
        );

        const hand = (who: Agent, ids: readonly string[]) => {
          who.models.set("mine", {
            ...file,
            units: "mm",
            verts: file?.verts ?? [],
            faces: file?.faces ?? [],
            ids,
          });

          return who.call("box_put_mesh", { name: "mine", ...quiet });
        };

        yield* bea.must("box_remove", {
          on: [Pick.cases.Ids.make({ kind: "vertices", ids: top })],
          how: "delete",
          ...quiet,
        });

        const saved = file?.ids ?? [];
        const { said } = yield* hand(ann, saved);

        expect(said).toContain(
          `team/bea removed point ${top[0] ?? ""} in version 4`
        );
        expect(said).toContain(
          `${top.length - 1} more in the file are gone too`
        );
        expect(said).toContain("mark a point `new` in the ids list");
        expect((yield* hand(bea, saved)).said).toContain("you removed point");
        expect((yield* hand(ann, ["9.9", ...saved.slice(1)])).said).toContain(
          "there is no point 9.9 here"
        );

        const marked = yield* hand(
          ann,
          saved.map((id) => (top.includes(id) ? "new" : id))
        );

        expect(marked.refused, marked.said).toBe(false);
      })
    )
);
