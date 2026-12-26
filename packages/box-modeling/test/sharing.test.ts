import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import type { SavedPart } from "../src/part.js";
import { Pick } from "../src/select.js";
import { item } from "../src/vector.js";
import { bare, crew, crewed, decodeTouched, pipeAt, tube } from "./crew.js";

const joint = [Pick.cases.Named.make({ name: "joint" })];

const near = (z: number) => [
  Pick.cases.Near.make({ kind: "vertices", at: { x: 5, y: 0, z } }),
];

const ringOf = (part: typeof SavedPart.Type | undefined) =>
  (part?.rings?.joint ?? []).map((vertex) => item(part?.verts ?? [], vertex));

const spots = (ring: readonly (readonly number[])[]) =>
  new Set(ring.map((point) => point.join(":")));

const lowered = ringOf(pipeAt(6, 0)).map(([x, y, z]) => [x, y, z - 1] as const);

const refit = {
  name: "joint",
  on: joint,
  points: lowered,
  picture: false,
};

it.effect("a part comes back out exactly as it went in", () =>
  crewed(
    Effect.gen(function* roundTrip() {
      const { ann } = yield* crew;
      const { ids, ...upper } = bare(yield* ann.saved("upper"));

      expect(ids).toHaveLength(tube.positions.length);
      expect(upper).toEqual(pipeAt(6, 0));
    })
  )
);

it.effect(
  "a seam moves only when both sides agree, and then on both sides",
  () =>
    crewed(
      Effect.gen(function* together() {
        const { ann, bea } = yield* crew;
        const alone = yield* ann.call("box_seam", refit);

        expect(alone.refused).toBe(true);
        expect(alone.said).toContain("team/bea");

        yield* ann.answer("AgreeSeam", { seam: "joint", minutes: 5 });
        ann.messenger.state.down = true;

        const kept = yield* ann.call("box_ask", {
          kind: "seam",
          about: "joint",
        });

        expect(kept.said).toContain("wasn't confirmed");
        ann.messenger.state.down = false;
        yield* ann.call("box_who", {});
        yield* ann.call("box_who", {});
        expect(ann.messenger.sent.map(({ to }) => to)).toEqual(["team/bea"]);
        expect((yield* bea.call("box_who", {})).said).toContain("team/ann");

        yield* bea.answer("AgreeSeam", { seam: "joint", minutes: 5 });
        expect((yield* ann.call("box_who", { answered: true })).said).toContain(
          '"answer":"yes"'
        );

        const moved = yield* ann.call("box_seam", refit);
        const above = ringOf(yield* ann.saved("upper"));
        const below = ringOf(yield* bea.saved("lower"));

        expect(moved.refused).toBe(false);
        expect(above).toEqual(lowered);
        expect(spots(below)).toEqual(spots(above));

        yield* ann.call("box_undo", { picture: false });
        expect(ringOf(yield* bea.saved("lower"))).toEqual(
          ringOf(pipeAt(-6, 0))
        );
      })
    )
);

it.effect("a support loop has the seam's protection", () =>
  crewed(
    Effect.gen(function* support() {
      const { ann, director } = yield* crew;

      const on = [Pick.cases.Named.make({ name: "joint.support" })];

      const pushed = yield* ann.call("box_move", {
        on,
        by: { z: 1 },
        picture: false,
      });

      expect(pushed.refused).toBe(true);

      const loop = tube.positions
        .filter((point) => Math.round(point[2]) === -2)
        .map(([x, y]) => [x, y, 5]);

      const fitted = {
        name: "joint.support",
        on,
        points: loop,
        picture: false,
      };

      expect((yield* ann.call("box_seam", fitted)).said).toContain("team/bea");

      yield* director.call("box_open", { part: "upper" });
      expect((yield* director.call("box_seam", fitted)).refused).toBe(false);
      expect(
        (yield* director.saved("upper"))?.groups?.["joint.support"]
      ).toHaveLength(8);
    })
  )
);

it.effect("a claim stops others, soft edges included, until it's lent", () =>
  crewed(
    Effect.gen(function* claimed() {
      const { ann, bea } = yield* crew;

      const push = {
        on: near(8),
        by: { x: 0.5 },
        soft: { radius: 6 },
        picture: false,
      };

      yield* ann.call("box_claim", { region: "top", on: near(12) });
      yield* bea.call("box_open", { part: "upper" });

      const hard = yield* bea.call("box_move", {
        on: near(8),
        by: { x: 0.5 },
        picture: false,
      });

      const soft = yield* bea.call("box_move", push);

      expect(hard.refused).toBe(false);
      expect(soft.refused).toBe(true);
      expect(soft.said).toContain("team/ann");

      yield* ann.answer("LendRegion", { region: "top", to: "team/bea" });
      expect((yield* bea.call("box_move", push)).refused).toBe(false);
    })
  )
);

it.effect("a move says every point it touched, and undo is only your own", () =>
  crewed(
    Effect.gen(function* told() {
      const { ann, bea } = yield* crew;
      const before = yield* ann.saved("upper");

      const soft = yield* ann.call("box_move", {
        on: near(12),
        by: { x: 0.5 },
        soft: { radius: 5 },
        picture: false,
      });

      const { touched } = yield* decodeTouched(soft.said);
      const after = yield* ann.saved("upper");

      const changed = (after?.verts ?? []).flatMap((point, vertex): string[] =>
        point.every((value, axis) => value === before?.verts[vertex]?.[axis])
          ? []
          : [after?.ids?.[vertex] ?? ""]
      );

      expect(changed.length).toBeGreaterThan(1);
      expect(
        [...touched.furthest.map(({ id }) => id), ...touched.rest].toSorted()
      ).toEqual(changed.toSorted());

      expect((yield* bea.call("box_undo", { picture: false })).refused).toBe(
        true
      );
      expect((yield* ann.call("box_undo", { picture: false })).refused).toBe(
        false
      );
      expect(bare(yield* ann.saved("upper"))).toEqual(bare(before));
    })
  )
);

it.effect("a newcomer who replays the journal holds the same model", () =>
  crewed(
    Effect.gen(function* newcomer() {
      const { ann, bea, join } = yield* crew;

      yield* Effect.all(
        [ann, bea].flatMap(({ call }, side) =>
          [3, 7, 11].map((height) =>
            call("box_move", {
              on: near(side === 0 ? height : -height),
              by: { z: 0.25 },
              picture: false,
            })
          )
        ),
        { concurrency: 6 }
      );

      const cyd = yield* join("team/cyd");

      yield* cyd.call("box_open", {});

      for (const part of ["upper", "lower"]) {
        expect(yield* cyd.saved(part)).toEqual(yield* ann.saved(part));
        expect(yield* bea.saved(part)).toEqual(yield* ann.saved(part));
      }
    })
  )
);

it.effect("notes pinned at the same moment are all kept", () =>
  crewed(
    Effect.gen(function* notes() {
      const { director, ann, bea } = yield* crew;

      yield* Effect.all(
        [ann, bea].flatMap(({ must, agent }) =>
          ["one", "two"].map((text) =>
            must("box_note", {
              text: `${agent} ${text}`,
              on: near(agent === "team/ann" ? 3 : -3),
            })
          )
        ),
        { concurrency: 4 }
      );

      const { said } = yield* director.must("box_who", {});

      for (const text of ["ann one", "ann two", "bea one", "bea two"]) {
        expect(said).toContain(`team/${text}`);
      }
    })
  )
);

const turnedOne = (part: typeof SavedPart.Type | undefined) => {
  const ring = part?.rings?.joint ?? [];
  const verts = [...(part?.verts ?? [])];

  for (const [slot, vertex] of ring.entries()) {
    verts[vertex] = item(
      part?.verts ?? [],
      item(ring, (slot + 1) % ring.length)
    );
  }

  return { ...pipeAt(6, 0), ...part, verts };
};

it.effect(
  "handing in a part never moves its neighbour, even where an old place meets a new one",
  () =>
    crewed(
      Effect.gen(function* handedIn() {
        const { director } = yield* crew;

        const upper = turnedOne(yield* director.saved("upper"));
        const lower = turnedOne(yield* director.saved("lower"));

        director.models.set("upper-in", upper);
        director.models.set("lower-in", lower);
        yield* director.must("box_open", { part: "upper" });
        yield* director.must("box_put_mesh", {
          name: "upper-in",
          picture: false,
        });
        yield* director.must("box_open", { part: "lower" });
        yield* director.must("box_put_mesh", {
          name: "lower-in",
          picture: false,
        });

        expect((yield* director.saved("upper"))?.verts).toEqual(upper.verts);
        expect((yield* director.saved("lower"))?.verts).toEqual(lower.verts);
      })
    )
);
