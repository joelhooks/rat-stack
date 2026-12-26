import { DatabaseSync } from "node:sqlite";

import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";

import { Pick } from "../src/select.js";
import { Primitive } from "../src/shapes.js";
import { agentIn, bare, crew, crewed, openFolder, tube } from "./crew.js";

const near = (z: number, x = 5) => [
  Pick.cases.Near.make({ kind: "vertices", at: { x, y: 0, z } }),
];

const sideAt = (z: number) => [
  Pick.cases.Near.make({ kind: "faces", at: { x: 5, y: 2, z } }),
];

const quiet = { picture: false } as const;

const nudge = (z: number, by: number, x = 5) => ({
  on: near(z, x),
  by: { x: by },
  ...quiet,
});

const together = Effect.gen(function* together() {
  const team = yield* crew;

  yield* team.bea.must("box_open", { part: "upper" });

  return team;
});

const Who = Schema.fromJsonString(
  Schema.Struct({
    regions: Schema.Array(
      Schema.Struct({ region: Schema.String, by: Schema.String })
    ),
    askedOfYou: Schema.Array(Schema.Struct({ about: Schema.String })),
  })
);

const decodeWho = Schema.decodeUnknownEffect(Who);

it.effect("undo stops at a name somebody has put on what it would remove", () =>
  crewed(
    Effect.gen(function* named() {
      const { ann, bea, join } = yield* together;

      yield* ann.must("box_extrude", {
        on: sideAt(10),
        by: { x: 3 },
        ...quiet,
      });
      yield* bea.must("box_name", {
        name: "knob",
        on: near(12, 9),
        as: "group",
        ...quiet,
      });

      const undone = yield* ann.call("box_undo", quiet);

      expect(undone.refused).toBe(true);
      expect(undone.said).toContain("team/bea has built on it");
      yield* bea.must("box_who", {});

      const cyd = yield* join("team/cyd");

      yield* cyd.must("box_open", { part: "upper" });
      expect((yield* cyd.saved("upper"))?.groups).toHaveProperty("knob");
    })
  )
);

it.effect(
  "undo leaves the settings alone once others have worked under them",
  () =>
    crewed(
      Effect.gen(function* settings() {
        const file = yield* openFolder;
        const ann = yield* agentIn(file, "team/ann", "member");
        const bea = yield* agentIn(file, "team/bea", "member");

        const box = {
          form: Primitive.cases.Box.make({ size: { x: 4, y: 4, z: 4 } }),
          ...quiet,
        };

        yield* ann.must("box_open", { mirror: false, levels: 0 });
        yield* bea.must("box_open", { mirror: false, levels: 0 });
        yield* bea.must("box_add", box);

        const undone = yield* ann.call("box_undo", quiet);

        expect(undone.refused).toBe(true);
        expect(undone.said).toContain("team/bea");
      })
    )
);

it.effect("a file that doesn't add up says so every time, to everybody", () =>
  crewed(
    Effect.gen(function* broken() {
      const file = yield* openFolder;
      const ann = yield* agentIn(file, "team/ann", "member");

      yield* ann.must("box_open", { mirror: false, levels: 0 });

      const database = new DatabaseSync(file);

      const row = database
        .prepare("SELECT stream, event FROM events ORDER BY sequence LIMIT 1")
        .get();

      database
        .prepare(
          "INSERT INTO events (stream, sequence, event) VALUES (?, ?, ?)"
        )
        .run(
          String(row?.stream),
          99,
          String(row?.event).replace(
            /"patch":\{.*?\},"undoes"/u,
            '"patch":{"points":[{"id":"9.9","was":[1,2,3],"now":[4,5,6]}],"faces":[],"names":[]},"undoes"'
          )
        );
      database.close();

      const bea = yield* agentIn(file, "team/bea", "member");

      for (const { call } of [ann, ann, bea, bea]) {
        const { refused, said } = yield* call("box_open", {});

        expect(refused).toBe(true);
        expect(said).toContain("can't be read");
      }
    })
  )
);

it.effect(
  "a checkpoint or an older file never takes somebody else's later work with it",
  () =>
    crewed(
      Effect.gen(function* older() {
        const { ann, bea } = yield* together;

        yield* ann.must("box_checkpoint", { name: "c" });
        yield* ann.must("box_save", { name: "mine" });
        yield* ann.must("box_move", nudge(8, 1));
        yield* ann.must("box_undo", { to: "c", ...quiet });
        yield* bea.must("box_move", nudge(12, 2));
        yield* ann.must("box_move", nudge(12, 0.5, 7));

        const kept = bare(yield* bea.saved("upper"));

        for (const [tool, input] of [
          ["box_undo", { to: "c", ...quiet }],
          ["box_put_mesh", { name: "mine", ...quiet }],
        ] as const) {
          const { refused, said } = yield* ann.call(tool, input);

          expect(refused).toBe(true);
          expect(said).toContain("team/bea");
        }

        expect(bare(yield* bea.saved("upper"))).toEqual(kept);
      })
    )
);

it.effect("a move that landed is never reported as refused", () =>
  crewed(
    Effect.gen(function* landed() {
      const { ann, bea } = yield* together;

      yield* ann.engine.switchOff;

      const { picture: _, ...push } = nudge(12, 2);
      const moved = yield* ann.must("box_move", push);

      expect(moved.said).toContain("its picture couldn't be drawn");
      expect(
        (yield* bea.saved("upper"))?.verts.some(([x]) => Math.abs(x - 7) < 1e-9)
      ).toBe(true);
    })
  )
);

it.effect("taking back two moves says so when only one could go", () =>
  crewed(
    Effect.gen(function* partly() {
      const { ann, bea } = yield* together;

      yield* ann.must("box_move", nudge(8, 1));
      yield* ann.must("box_move", nudge(12, 1));
      yield* bea.must("box_move", nudge(8, 1, 6));

      const undone = yield* ann.must("box_undo", { steps: 2, ...quiet });

      expect(undone.said).toContain("Took back 1 of 2 moves");
      expect(undone.said).toContain("team/bea");
    })
  )
);

it.effect(
  "a claim that has ended stays ended, whatever its owner does next",
  () =>
    crewed(
      Effect.gen(function* ended() {
        const { ann, bea } = yield* together;

        yield* ann.must("box_claim", {
          region: "a",
          on: near(12),
          quietMinutes: 1,
        });
        yield* TestClock.adjust("2 minutes");
        yield* bea.must("box_claim", { region: "b", on: near(12) });
        yield* ann.must("box_move", nudge(8, 1));
        yield* bea.must("box_move", nudge(12, 1));

        const { regions } = yield* decodeWho(
          (yield* bea.must("box_who", {})).said
        );

        expect(regions).toMatchObject([{ region: "b", by: "team/bea" }]);
      })
    )
);

it.effect("a claim lasts as long as its owner keeps working", () =>
  crewed(
    Effect.gen(function* working() {
      const { ann, bea } = yield* together;

      yield* ann.must("box_claim", {
        region: "a",
        on: near(12),
        quietMinutes: 10,
      });
      yield* TestClock.adjust("6 minutes");
      yield* ann.must("box_move", nudge(8, 1));
      yield* TestClock.adjust("6 minutes");
      expect((yield* bea.call("box_move", nudge(12, 1))).refused).toBe(true);
      yield* TestClock.adjust("6 minutes");
      expect((yield* bea.call("box_move", nudge(12, 1))).refused).toBe(false);
    })
  )
);

it.effect("a claim grows for its owner and for whoever it's lent to", () =>
  crewed(
    Effect.gen(function* grows() {
      const { ann, bea, join } = yield* together;
      const cyd = yield* join("team/cyd");

      yield* cyd.must("box_open", { part: "upper" });
      yield* ann.must("box_claim", { region: "top", on: near(12) });
      yield* ann.answer("LendRegion", { region: "top", to: "team/bea" });
      yield* bea.must("box_extrude", {
        on: sideAt(10),
        by: { x: 3 },
        ...quiet,
      });

      const pushed = yield* cyd.call("box_move", nudge(12, 1, 9));

      expect(pushed.refused).toBe(true);
      expect(pushed.said).toContain("team/ann");
    })
  )
);

it.effect("a name inside somebody's region can't be moved or unlocked", () =>
  crewed(
    Effect.gen(function* unlocked() {
      const { ann, bea } = yield* together;
      const eye = { name: "eye", on: near(12), as: "group", ...quiet };

      yield* ann.must("box_claim", { region: "top", on: near(12) });
      yield* ann.must("box_name", { ...eye, lock: true });

      for (const change of [
        { ...eye, lock: false },
        { ...eye, on: near(8) },
      ]) {
        expect((yield* bea.call("box_name", change)).said).toContain(
          "team/ann is working in"
        );
      }
    })
  )
);

it.effect("asking again after a no sends a new message", () =>
  crewed(
    Effect.gen(function* again() {
      const { ann, bea } = yield* together;
      const request = { kind: "region", about: "top" };

      yield* ann.must("box_claim", { region: "top", on: near(12) });
      yield* bea.must("box_ask", request);

      const { requests } = yield* decodeRequests(
        (yield* ann.must("box_who", {})).said
      );

      yield* ann.answer("DeclineRequest", {
        request: requests[0]?.request ?? "",
      });
      yield* bea.must("box_ask", request);

      expect(bea.messenger.sent).toHaveLength(2);
      expect(
        (yield* decodeWho((yield* ann.must("box_who", {})).said)).askedOfYou
      ).toHaveLength(1);
      expect((yield* ann.call("box_ask", request)).refused).toBe(true);
    })
  )
);

it.effect("asking for a seam goes to the side that still has to agree", () =>
  crewed(
    Effect.gen(function* side() {
      const { ann, join } = yield* crew;
      const cyd = yield* join("team/cyd");

      yield* cyd.must("box_open", { part: "upper" });
      yield* ann.answer("AgreeSeam", { seam: "joint", minutes: 5 });
      yield* cyd.must("box_ask", { kind: "seam", about: "joint" });
      expect(cyd.messenger.sent.map(({ to }) => to)).toEqual(["team/bea"]);
    })
  )
);

it.effect("an agreement about a seam runs out", () =>
  crewed(
    Effect.gen(function* out() {
      const { ann, bea } = yield* crew;

      const fit = (z: number) =>
        ann.call("box_seam", {
          name: "joint",
          on: [Pick.cases.Named.make({ name: "joint" })],
          points: tube.positions
            .filter((point) => Math.round(point[2]) === -6)
            .map(([x, y]) => [x, y, z]),
          ...quiet,
        });

      for (const { answer } of [ann, bea]) {
        yield* answer("AgreeSeam", { seam: "joint", minutes: 5 });
      }

      expect((yield* fit(-0.25)).refused).toBe(false);
      yield* TestClock.adjust("6 minutes");
      expect((yield* fit(-0.5)).said).toContain("both sides agree");
    })
  )
);

it.effect("taking a part back stops once somebody else has built in it", () =>
  crewed(
    Effect.gen(function* imported() {
      const { director, bea } = yield* crew;

      yield* director.must("box_import", {
        name: "upper",
        part: "spare",
        mirror: false,
        ...quiet,
      });
      yield* bea.must("box_open", { part: "spare" });

      const [id = ""] = (yield* bea.saved("spare"))?.ids ?? [];

      yield* bea.must("box_put_morph", {
        morph: "smile",
        offsets: [{ id, by: [0, 0, 1] }],
        ...quiet,
      });
      expect((yield* director.call("box_undo", quiet)).said).toContain(
        "team/bea has built on it"
      );
      yield* bea.must("box_undo", quiet);
      yield* bea.must("box_add", {
        form: Primitive.cases.Box.make({ size: { x: 2, y: 2, z: 2 } }),
        at: { x: 30 },
        ...quiet,
      });

      const undone = yield* director.call("box_undo", quiet);

      expect(undone.refused).toBe(true);
      expect(undone.said).toContain("team/bea");
    })
  )
);

it.effect("saving every part also saves what is in no part", () =>
  crewed(
    Effect.gen(function* loose() {
      const file = yield* openFolder;
      const ann = yield* agentIn(file, "team/ann", "member");

      yield* ann.must("box_open", { mirror: false, levels: 0 });
      yield* ann.must("box_add", {
        form: Primitive.cases.Box.make({ size: { x: 2, y: 2, z: 2 } }),
        ...quiet,
      });
      yield* ann.must("box_import", {
        name: "upper",
        part: "upper",
        mirror: false,
        ...quiet,
      });
      yield* ann.must("box_save", { name: "all", every_part: true });
      expect(ann.models.get("all-in-no-part")?.verts).toHaveLength(26);
      expect(ann.models.get("all-upper")?.verts).toHaveLength(32);
    })
  )
);

it.effect("a point cut into a seam joins the seam", () =>
  crewed(
    Effect.gen(function* cut() {
      const { ann, bea } = yield* crew;

      for (const { answer } of [ann, bea]) {
        yield* answer("AgreeSeam", { seam: "joint", minutes: 5 });
      }

      yield* ann.must("box_cut", {
        at: { x: 4.6, y: 2, z: 0 },
        ...quiet,
      });
      yield* TestClock.adjust("6 minutes");

      const pushed = yield* ann.call("box_move", {
        on: [
          Pick.cases.Near.make({
            kind: "vertices",
            at: { x: 4.3, y: 1.8, z: 0 },
          }),
        ],
        by: { x: 2 },
        ...quiet,
      });

      expect(pushed.refused).toBe(true);
      expect(pushed.said).toContain("both sides agree");
    })
  )
);

it.effect("only its owner may release, lend, answer or change a thing", () =>
  crewed(
    Effect.gen(function* owners() {
      const { director, ann, bea, join } = yield* together;
      const cyd = yield* join("team/cyd");

      yield* cyd.must("box_open", { part: "upper" });
      yield* ann.must("box_claim", { region: "top", on: near(12) });
      yield* bea.must("box_ask", { kind: "region", about: "top" });

      const { requests } = yield* decodeRequests(
        (yield* ann.must("box_who", {})).said
      );

      for (const [command, input] of [
        ["ReleaseRegion", { region: "top" }],
        ["LendRegion", { region: "top", to: "team/cyd" }],
        ["DeclineRequest", { request: requests[0]?.request ?? "" }],
        ["AgreeSeam", { seam: "joint", minutes: 5 }],
      ] as const) {
        const { said } = yield* cyd.answer(command, input);

        expect(said, command).toContain("NotYours");
      }

      expect(
        (yield* cyd.call("box_share_seam", {
          seam: "joint",
          on: near(0),
          sides: ["team/cyd", "team/ann"],
        })).said
      ).toContain("only");

      yield* ann.must("box_put_morph", {
        morph: "smile",
        offsets: [{ id: "2.0", by: [0, 0, 1] }],
        ...quiet,
      });
      yield* cyd.must("box_look", { mix: { smile: 1 } });

      for (const verdict of ["still_right", "approve"]) {
        expect(
          (yield* cyd.call("box_judge_morph", { morph: "smile", verdict })).said
        ).toContain("belongs to");
      }

      yield* director.must("box_open", { part: "upper" });
      yield* director.must("box_look", { mix: { smile: 1 } });
      yield* director.must("box_judge_morph", {
        morph: "smile",
        verdict: "approve",
      });
      expect(
        (yield* cyd.call("box_judge_morph", {
          morph: "smile",
          verdict: "reopen",
          why: "a try",
        })).said
      ).toContain("belongs to");
    })
  )
);

const Requests = Schema.fromJsonString(
  Schema.Struct({
    askedOfYou: Schema.Array(Schema.Struct({ request: Schema.String })),
  })
);

const decodeRequests = (said: string) =>
  Schema.decodeEffect(Requests)(said).pipe(
    Effect.map(({ askedOfYou }) => ({ requests: askedOfYou }))
  );

it.effect("a command id used twice for different things is refused", () =>
  crewed(
    Effect.gen(function* reused() {
      const { ann, bea } = yield* together;

      yield* ann.must("box_claim", { region: "one", on: near(12) });
      yield* ann.must("box_claim", { region: "two", on: near(8) });

      const release = (region: string) =>
        ann.call("model_ReleaseRegion_send", {
          target: "pipe",
          input: { region },
          commandId: "1",
        });

      expect((yield* release("one")).refused).toBe(false);
      expect((yield* release("one")).refused).toBe(false);
      expect((yield* release("two")).said).toContain("CommandReused");

      yield* bea.must("box_claim", { region: "one", on: near(12) });
      expect(
        (yield* bea.call("model_ReleaseRegion_send", {
          target: "pipe",
          input: { region: "one" },
          commandId: "1",
        })).said
      ).toContain("CommandReused");
    })
  )
);
