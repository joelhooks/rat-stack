import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Clock, Context, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";

import { commandMessenger } from "../src/command-messenger.js";
import { isAsItWas } from "../src/commit-rule.js";
import { Ledger, ledgerLayer } from "../src/ledger.js";
import type { CommitRefusal, Draft, LedgerFailure } from "../src/ledger.js";
import { Message, Messenger } from "../src/messenger.js";
import type { MessageUnconfirmed } from "../src/messenger.js";
import { applyAll, emptyForm } from "../src/patch.js";
import { Pick } from "../src/select.js";
import { RULES } from "../src/shared-model.js";
import { EventFile } from "../src/sqlite-host.js";
import { item } from "../src/vector.js";
import { agentIn, crewed, openFolder } from "./crew.js";

const open = (file: string, agent: string, directs = false) =>
  Layer.build(ledgerLayer({ file, model: "m", agent, directs })).pipe(
    Effect.map((context) => Context.get(context, Ledger))
  );

const refusedAs = (
  failure: CommitRefusal | LedgerFailure | MessageUnconfirmed,
  tag: string,
  by?: string
) => {
  expect(failure).toHaveProperty("_tag", tag);

  if (by !== undefined) {
    expect(failure).toHaveProperty("by", by);
  }
};

const nothing = { points: [], faces: [], names: [] };

const draft = (base: number, patch: Partial<Draft["patch"]>): Draft => ({
  base,
  did: "a move",
  patch: { ...nothing, ...patch },
  reads: nothing,
  undoes: null,
  place: null,
});

const square = ["1.0", "1.1", "1.2", "1.3"];

const quad = Effect.gen(function* quad() {
  const file = yield* openFolder;
  const ann = yield* open(file, "ann");
  const bea = yield* open(file, "bea");

  yield* ann.commit(
    draft(0, {
      points: [...square, "1.4"].map((id, at) => ({
        id: id.replace("1.", "+."),
        was: null,
        now: [at, at % 2, 0],
      })),
    })
  );

  return { file, ann, bea };
});

const many = (count: number) =>
  Array.from({ length: count }, (_, place) => ({
    id: `+.${place}`,
    was: null,
    now: [place, 0, 0] as const,
  }));

const face = (count: number, corners: readonly string[]) => ({
  id: `+.${count}`,
  was: null,
  now: corners,
});

it.effect("two agents can't both fill the same hole", () =>
  crewed(
    Effect.gen(function* filled() {
      const { ann, bea } = yield* quad;

      yield* ann.commit(draft(1, { faces: [face(0, square)] }));

      const second = yield* Effect.flip(
        bea.commit(draft(1, { faces: [face(0, square.toReversed())] }))
      );

      refusedAs(second, "StaleRevision", "ann");
    })
  )
);

it.effect("three faces can't end up on one edge by racing", () =>
  crewed(
    Effect.gen(function* crowdedEdge() {
      const { ann, bea } = yield* quad;

      yield* ann.commit(draft(1, { faces: [face(0, ["1.0", "1.1", "1.2"])] }));
      yield* ann.commit(draft(2, { faces: [face(0, ["1.1", "1.0", "1.3"])] }));

      const third = yield* Effect.flip(
        bea.commit(draft(1, { faces: [face(0, ["1.0", "1.1", "1.4"])] }))
      );

      refusedAs(third, "StaleRevision", "ann");
    })
  )
);

it.effect(
  "a face that was away and came back doesn't block an undo beside it",
  () =>
    crewed(
      Effect.gen(function* cameBack() {
        const { ann, bea } = yield* quad;

        const sides = [
          ["1.0", "1.1", "1.2"],
          ["1.1", "1.0", "1.3"],
          ["1.0", "1.1", "1.4"],
        ];

        const [first = [], , third = []] = sides;

        yield* ann.commit(
          draft(1, { faces: sides.map((corners, at) => face(at, corners)) })
        );
        yield* bea.commit(
          draft(2, { faces: [{ id: "2.2", was: third, now: null }] })
        );
        yield* ann.commit(
          draft(3, { faces: [{ id: "2.0", was: first, now: null }] })
        );
        yield* ann.commit({
          ...draft(4, { faces: [{ id: "2.0", was: null, now: first }] }),
          undoes: 4,
        });
        expect(
          yield* bea.commit({
            ...draft(5, { faces: [{ id: "2.2", was: null, now: third }] }),
            undoes: 3,
          })
        ).toBe(6);
      })
    )
);

it.effect(
  "undo doesn't bring a face back into a hole somebody has filled",
  () =>
    crewed(
      Effect.gen(function* filledSince() {
        const { ann, bea } = yield* quad;

        yield* ann.commit(draft(1, { faces: [face(0, square)] }));
        yield* ann.commit(
          draft(2, { faces: [{ id: "2.0", was: square, now: null }] })
        );
        yield* bea.commit(draft(3, { faces: [face(0, square)] }));
        refusedAs(
          yield* Effect.flip(
            ann.commit({
              ...draft(4, { faces: [{ id: "2.0", was: null, now: square }] }),
              undoes: 3,
            })
          ),
          "BuiltOn",
          "bea"
        );
      })
    )
);

it.effect("a hole that was filled again by an undo can't be filled twice", () =>
  crewed(
    Effect.gen(function* filledAgain() {
      const { ann, bea } = yield* quad;
      const gone = { faces: [{ id: "2.0", was: square, now: null }] };
      const back = { faces: [{ id: "2.0", was: null, now: square }] };

      yield* ann.commit(draft(1, { faces: [face(0, square)] }));
      yield* ann.commit(draft(2, gone));

      const fill = draft(3, { faces: [face(0, square.toReversed())] });

      yield* ann.commit({ ...draft(3, back), undoes: 3 });
      refusedAs(yield* Effect.flip(bea.commit(fill)), "StaleRevision", "ann");

      for (let base = 4; base < 20; base += 2) {
        yield* ann.commit(draft(base, gone));
        yield* ann.commit({ ...draft(base + 1, back), undoes: base + 1 });
        refusedAs(yield* Effect.flip(bea.commit(fill)), "StaleRevision", "ann");
      }
    })
  )
);

it.effect("two undos don't put two faces in one hole", () =>
  crewed(
    Effect.gen(function* twoUndos() {
      const { ann, bea } = yield* quad;

      const turn = (id: string, back: boolean) => ({
        faces: [{ id, was: back ? null : square, now: back ? square : null }],
      });

      yield* ann.commit(draft(1, { faces: [face(0, square)] }));
      yield* bea.commit(draft(2, turn("2.0", false)));
      yield* ann.commit(draft(3, { faces: [face(0, square)] }));
      yield* ann.commit(draft(4, turn("4.0", false)));
      yield* bea.commit({ ...draft(5, turn("2.0", true)), undoes: 3 });
      refusedAs(
        yield* Effect.flip(
          ann.commit({ ...draft(6, turn("4.0", true)), undoes: 5 })
        ),
        "BuiltOn",
        "bea"
      );
    })
  )
);

const flip = (id: string, corners: readonly string[], back: boolean) => ({
  faces: [{ id, was: back ? null : corners, now: back ? corners : null }],
});

it.effect("faces come back only if all of them stood together", () =>
  crewed(
    Effect.gen(function* allThree() {
      const { ann, bea } = yield* quad;
      const above = ["1.0", "1.1", "1.2"];
      const below = ["1.1", "1.0", "1.3"];
      const flap = ["1.0", "1.1", "1.4"];

      yield* ann.commit(draft(1, { faces: [face(0, above), face(1, below)] }));
      yield* ann.commit(draft(2, flip("2.0", above, false)));
      yield* bea.commit(draft(3, { faces: [face(0, flap)] }));
      yield* bea.commit(draft(4, flip("4.0", flap, false)));
      yield* ann.commit({ ...draft(5, flip("2.0", above, true)), undoes: 3 });
      yield* ann.commit(draft(6, flip("2.1", below, false)));
      refusedAs(
        yield* Effect.flip(
          bea.commit({ ...draft(7, flip("4.0", flap, true)), undoes: 5 })
        ),
        "BuiltOn",
        "ann"
      );
      yield* ann.commit({ ...draft(7, flip("2.1", below, true)), undoes: 7 });
    })
  )
);

it.effect("faces that already stood together can both come back", () =>
  crewed(
    Effect.gen(function* together() {
      const { ann, bea } = yield* quad;

      const fans = ["1.2", "1.3", "1.4"].map(
        (tip) => ["1.0", "1.1", tip] as const
      );

      const turn = (at: number, back: boolean) => {
        const corners = fans[at] ?? [];

        return {
          faces: [
            {
              id: `2.${at}`,
              was: back ? null : corners,
              now: back ? corners : null,
            },
          ],
        };
      };

      yield* ann.commit(
        draft(1, { faces: fans.map((corners, at) => face(at, corners)) })
      );
      yield* ann.commit(draft(2, turn(0, false)));
      yield* bea.commit(draft(3, turn(1, false)));
      yield* ann.commit({ ...draft(4, turn(0, true)), undoes: 3 });
      yield* bea.commit({ ...draft(5, turn(1, true)), undoes: 4 });
    })
  )
);

it.effect("a face that left and came back doesn't stop an older move", () =>
  crewed(
    Effect.gen(function* cameBack() {
      const { ann, bea } = yield* quad;
      const corners = ["1.0", "1.1", "1.3"];
      const gone = { faces: [{ id: "2.0", was: corners, now: null }] };
      const back = { faces: [{ id: "2.0", was: null, now: corners }] };

      yield* ann.commit(
        draft(1, {
          faces: [face(0, corners), face(1, ["1.0", "1.1", "1.2"])],
        })
      );
      yield* ann.commit(draft(2, gone));
      yield* ann.commit({ ...draft(3, back), undoes: 3 });
      yield* bea.commit(draft(2, { faces: [face(0, ["1.0", "1.1", "1.4"])] }));
    })
  )
);

it("steps that were dropped still count as change", () => {
  const stamp = {
    changed: 9,
    owner: 2,
    value: 2,
    by: "ann",
    corners: [],
    gone: false,
    past: [{ by: "ann", changed: 8 }],
    forgot: { bea: 5 },
  };

  expect([3, 6].map((since) => isAsItWas(stamp, since))).toEqual([false, true]);
});

it.effect("an undo step stays small, however often its points have moved", () =>
  crewed(
    Effect.gen(function* small() {
      const { file, ann } = yield* quad;
      const database = new DatabaseSync(file);

      const size = () =>
        Number(
          database.prepare("SELECT length(state) AS size FROM states").get()
            ?.size
        );

      const sizes: number[] = [];

      for (let base = 1; base < 60; base += 1) {
        yield* ann.commit(
          draft(base, {
            points: [...square, "1.4"].map((id, at) => ({
              id,
              was: [at, at % 2, base - 1],
              now: [at, at % 2, base],
            })),
          })
        );
        sizes.push(size());
      }

      database.close();

      const each = (item(sizes, 58) - item(sizes, 28)) / 30;

      expect(each).toBeGreaterThan(0);
      expect(each).toBeLessThan(300);
    })
  )
);

it.effect("a move made before a point was locked doesn't land on it", () =>
  crewed(
    Effect.gen(function* locked() {
      const { ann, bea } = yield* quad;

      yield* ann.commit(
        draft(1, {
          names: [
            {
              name: "eye",
              was: null,
              now: { kind: "group", locked: true, points: ["1.0"] },
            },
          ],
        })
      );

      const late = yield* Effect.flip(
        bea.commit(
          draft(1, { points: [{ id: "1.0", was: [0, 0, 0], now: [5, 0, 0] }] })
        )
      );

      refusedAs(late, "StaleRevision", "ann");
    })
  )
);

it.effect("a move made on an older version of what it read is refused", () =>
  crewed(
    Effect.gen(function* checked() {
      const { ann, bea } = yield* quad;

      yield* ann.commit(
        draft(1, {
          faces: [face(0, square)],
          names: [
            {
              name: "eye",
              was: null,
              now: { kind: "group", locked: false, points: ["1.0"] },
            },
          ],
          parts: [{ name: "low", was: null, now: { mirror: false } }],
          morphs: [
            {
              name: "low/smile",
              points: [{ id: "1.0", was: null, now: [0, 0, 1] }],
            },
          ],
          settings: {
            was: { mirror: true, levels: 2 },
            now: { mirror: false, levels: 0 },
          },
        })
      );

      const eye = { kind: "group", locked: false, points: ["1.1"] } as const;

      const free = {
        points: [
          { id: "1.3", was: [3, 1, 0] as const, now: [3, 2, 0] as const },
        ],
      };

      yield* bea.commit({
        ...draft(1, free),
        reads: { ...nothing, points: ["1.3"] },
      });

      for (const late of [
        { ...draft(1, {}), reads: { ...nothing, faces: ["2.0"] } },
        { ...draft(1, {}), reads: { ...nothing, names: ["name:eye"] } },
        { ...draft(1, {}), reads: { ...nothing, names: ["part:low"] } },
        { ...draft(1, {}), reads: { ...nothing, names: ["settings:"] } },
        draft(1, { names: [{ name: "eye", was: eye, now: eye }] }),
        draft(1, {
          parts: [{ name: "low", was: null, now: { mirror: true } }],
        }),
        draft(1, {
          morphs: [
            {
              name: "low/smile",
              points: [{ id: "1.1", was: null, now: [0, 0, 1] }],
            },
          ],
        }),
        draft(1, {
          settings: {
            was: { mirror: true, levels: 2 },
            now: { mirror: true, levels: 1 },
          },
        }),
        draft(1, { points: [{ id: "1.0", was: [0, 0, 0], now: null }] }),
      ]) {
        refusedAs(yield* Effect.flip(bea.commit(late)), "StaleRevision", "ann");
      }
    })
  )
);

it.effect(
  "asking twice is one request, until the region has a new holder",
  () =>
    crewed(
      Effect.gen(function* reopened() {
        const { file, ann, bea } = yield* quad;
        const director = yield* open(file, "director", true);

        yield* ann.claim("top", ["1.0"], 5);
        yield* bea.ask("r", "region", "top");
        yield* ann.commit(
          draft(1, { points: [{ id: "1.0", was: [0, 0, 0], now: [1, 0, 0] }] })
        );
        expect((yield* bea.facts).requests.r?.closed).toBeNull();
        yield* bea.confirmSent("r");
        yield* bea.ask("r", "region", "top");
        expect((yield* bea.facts).requests.r?.sent).toBe(true);

        yield* TestClock.adjust("6 minutes");
        yield* director.claim("top", ["1.0"], 5);
        yield* bea.ask("r", "region", "top");
        expect((yield* bea.facts).requests.r).toMatchObject({
          to: "director",
          sent: false,
        });
        refusedAs(
          yield* Effect.flip(director.ask("s", "region", "top")),
          "Unknown"
        );
        refusedAs(
          yield* Effect.flip(director.ask("s", "region", "nowhere")),
          "Unknown"
        );
      })
    )
);

const judge = (verdict: string) => ({ morph: "smile", verdict });

const studio = Effect.gen(function* studio() {
  const file = yield* openFolder;
  const ann = yield* agentIn(file, "team/ann", "member");
  const bea = yield* agentIn(file, "team/bea", "member");
  const director = yield* agentIn(file, "team/director", "director");

  yield* ann.must("box_open", { mirror: false, levels: 0 });
  yield* ann.must("box_import", {
    name: "upper",
    part: "head",
    mirror: false,
    picture: false,
  });

  for (const { must } of [ann, bea, director]) {
    yield* must("box_open", { part: "head" });
  }

  const [id = ""] = (yield* ann.saved("head"))?.ids?.slice(-1) ?? [];

  const smile = (by: number, more: { readonly made_on?: number } = {}) =>
    ann.must("box_put_morph", {
      morph: "smile",
      offsets: [{ id, by: [0, 0, by] }],
      picture: false,
      ...more,
    });

  const push = (by: number) =>
    bea.must("box_move", {
      on: [Pick.cases.Ids.make({ kind: "vertices", ids: [id] })],
      by: { x: by },
      picture: false,
    });

  const needs = bea
    .must("box_morphs", {})
    .pipe(
      Effect.map(({ said }) =>
        Number(/"needsLook":(?<count>\d+)/u.exec(said)?.groups?.count)
      )
    );

  return { ann, bea, director, id, smile, push, needs };
});

const mix = { mix: { smile: 1 } };

it.effect("nobody approves a version they haven't seen", () =>
  crewed(
    Effect.gen(function* unseen() {
      const { ann, director, smile, push } = yield* studio;

      yield* smile(1);
      yield* director.must("box_look", mix);
      yield* smile(2);

      const late = yield* director.call("box_judge_morph", judge("approve"));

      expect(late.refused).toBe(true);
      expect(late.said).toContain("team/ann changed it in version 4");

      yield* director.must("box_look", mix);
      yield* push(1);
      expect(
        (yield* director.call("box_judge_morph", judge("approve"))).said
      ).toContain("team/bea changed it");

      yield* director.must("box_look", mix);
      yield* director.must("box_judge_morph", judge("approve"));
      expect((yield* ann.call("box_undo", { picture: false })).refused).toBe(
        true
      );
    })
  )
);

it.effect("a mark goes only when its owner has seen the morph", () =>
  crewed(
    Effect.gen(function* seen() {
      const { ann, smile, push, needs } = yield* studio;

      yield* smile(1);
      yield* push(1);
      expect(yield* needs).toBe(1);

      yield* ann.must("box_look", { mix: { smile: 0 } });
      expect(
        (yield* ann.call("box_judge_morph", judge("still_right"))).refused
      ).toBe(true);

      yield* ann.must("box_open", { part: "head", morph: "smile" });
      yield* push(2);
      yield* ann.must("box_move", {
        on: [Pick.cases.Near.make({ kind: "vertices", at: { x: 5, z: 12 } })],
        by: { z: 0.1 },
        picture: false,
      });
      yield* ann.must("box_judge_morph", judge("still_right"));
      expect(yield* needs).toBeGreaterThan(0);

      yield* ann.must("box_look", mix);
      yield* ann.must("box_judge_morph", judge("still_right"));
      expect(yield* needs).toBe(0);
    })
  )
);

it.effect("undoing a morph brings its marks back too", () =>
  crewed(
    Effect.gen(function* marks() {
      const { ann, bea, smile, push, needs } = yield* studio;

      yield* smile(1);
      yield* push(1);
      yield* smile(2, { made_on: 4 });
      expect(yield* needs).toBe(0);
      yield* ann.must("box_undo", { picture: false });
      expect(yield* needs).toBe(1);
      yield* ann.must("box_undo", { picture: false });
      expect((yield* bea.must("box_morphs", {})).said).toContain('"morphs":[]');
    })
  )
);

it.effect(
  "a point added under a morph stays marked however little it moves",
  () =>
    crewed(
      Effect.gen(function* added() {
        const { ann, bea, id, needs } = yield* studio;

        yield* ann.must("box_put_morph", {
          morph: "smile",
          offsets: ((yield* ann.saved("head"))?.ids ?? []).map((one) => ({
            id: one,
            by: [0, 0, 1],
          })),
          picture: false,
        });
        yield* bea.must("box_extrude", {
          on: [
            Pick.cases.Near.make({ kind: "faces", at: { x: 5, y: 2, z: 10 } }),
          ],
          by: { x: 3 },
          picture: false,
        });

        const before = yield* needs;

        const fresh = ((yield* bea.saved("head"))?.ids ?? []).filter((one) =>
          one.startsWith("4.")
        );

        expect(before).toBeGreaterThanOrEqual(fresh.length);
        yield* bea.must("box_move", {
          on: [Pick.cases.Ids.make({ kind: "vertices", ids: fresh })],
          by: { x: 0.01 },
          picture: false,
        });
        expect(yield* needs).toBe(before);
        expect(id).not.toBe("");
      })
    )
);

it.effect("putting a morph in doesn't take you into it", () =>
  crewed(
    Effect.gen(function* outside() {
      const { ann, bea, id, smile } = yield* studio;
      const before = (yield* bea.saved("head"))?.verts;

      yield* smile(1);
      yield* ann.must("box_move", {
        on: [Pick.cases.Ids.make({ kind: "vertices", ids: [id] })],
        by: { x: 1 },
        picture: false,
      });
      expect((yield* bea.saved("head"))?.verts).not.toEqual(before);
    })
  )
);

it.effect(
  "a file written under older rules is worked out again from its history",
  () =>
    crewed(
      Effect.gen(function* older() {
        const { file, ann } = yield* quad;

        yield* ann.commit(
          draft(1, {
            names: [
              {
                name: "eye",
                was: null,
                now: { kind: "group", locked: false, points: ["1.0"] },
              },
            ],
          })
        );

        const wanted = yield* ann.facts;
        const database = new DatabaseSync(file);

        database.exec(
          `UPDATE states SET state = '{"revision":1}'; PRAGMA user_version = ${RULES - 1}`
        );

        const cyd = yield* open(file, "cyd");

        expect(yield* cyd.facts).toEqual(wanted);
        expect(
          yield* cyd.commit(
            draft(2, {
              points: [{ id: "1.3", was: [3, 1, 0], now: [3, 2, 0] }],
            })
          )
        ).toBe(3);

        database.exec(`PRAGMA user_version = ${RULES + 1}`);

        for (const refusal of [
          yield* Effect.flip(cyd.facts),
          yield* Effect.flip(cyd.since(0)),
          yield* Effect.flip(cyd.commit(draft(3, {}))),
        ]) {
          refusedAs(refusal, "OutdatedTools");
        }

        database.close();
        refusedAs(yield* Effect.flip(open(file, "dov")), "OutdatedTools");
      })
    )
);

it.effect("a move that can't be read is said, never skipped", () =>
  crewed(
    Effect.gen(function* damaged() {
      const { file, ann, bea } = yield* quad;
      const database = new DatabaseSync(file);

      database.exec(
        `UPDATE events SET event = replace(event, '"did":"a move"', '"did":7') WHERE sequence = 1`
      );
      database.close();

      for (const { since } of [ann, bea]) {
        refusedAs(yield* Effect.flip(since(0)), "StoreBroken");
      }
    })
  )
);

it.effect("a history that can't be replayed is said, not a crash", () =>
  crewed(
    Effect.gen(function* unplayable() {
      const { file, bea } = yield* quad;
      const database = new DatabaseSync(file);

      database.exec(
        `UPDATE events SET event = '{"_tag":"MoveLanded","revision":"x"}' WHERE sequence = 1`
      );
      database.exec("DELETE FROM states");
      database.close();
      refusedAs(yield* Effect.flip(bea.facts), "StoreBroken");
    })
  )
);

const flat = { mirror: false, levels: 0 };

const turn = (base: number) =>
  draft(base, {
    settings: { was: flat, now: { ...flat, mirror: true } },
  });

const layer = (by: number | null, before: number | null) => ({
  morphs: [
    {
      name: "smile",
      points: [
        {
          id: "1.0",
          was: before === null ? null : ([0, 0, before] as const),
          now: by === null ? null : ([0, 0, by] as const),
        },
      ],
    },
  ],
});

it.effect("the mirror doesn't turn while somebody's layer lands", () =>
  crewed(
    Effect.gen(function* turning() {
      const { ann, bea } = yield* quad;
      yield* ann.commit(draft(1, layer(1, null)));
      refusedAs(
        yield* Effect.flip(bea.commit(turn(1))),
        "StaleRevision",
        "ann"
      );
      yield* ann.commit({ ...draft(2, layer(null, 1)), undoes: 2 });
      yield* bea.commit(turn(1));
    })
  )
);

it.effect("a long history is worked out again without holding anybody up", () =>
  crewed(
    Effect.gen(function* long() {
      const file = yield* openFolder;
      const ann = yield* open(file, "ann");

      yield* ann.commit(draft(0, { points: many(2) }));

      const database = new DatabaseSync(file);

      database.exec("BEGIN");

      for (let sequence = 2; sequence <= 2500; sequence += 1) {
        database.exec(
          `INSERT INTO events (stream, sequence, event) SELECT stream, ${sequence}, replace(replace(event, '"revision":1', '"revision":${sequence}'), '"1.', '"${sequence}.') FROM events WHERE sequence = 1`
        );
      }

      database.exec("COMMIT");

      const bea = yield* open(file, "bea");
      const cyd = yield* open(file, "cyd");
      database.exec("DELETE FROM states");
      database.close();

      const began = performance.now();

      const landed = yield* Effect.all(
        [bea, cyd].map((one) => one.commit(draft(2500, { points: many(1) }))),
        { concurrency: "unbounded" }
      );

      expect(landed.toSorted((a, b) => a - b)).toEqual([2501, 2502]);
      expect(performance.now() - began).toBeLessThan(9000);
    })
  )
);

it.effect(
  "a first morph is dated by what it was made on, not when it lands",
  () =>
    crewed(
      Effect.gen(function* dates() {
        const { ann, bea } = yield* quad;

        yield* ann.commit(
          draft(1, { points: [{ id: "1.4", was: [4, 0, 0], now: [4, 1, 0] }] })
        );
        yield* bea.commit(
          draft(1, {
            morphs: [
              {
                name: "smile",
                points: [{ id: "1.0", was: null, now: [0, 0, 1] }],
              },
            ],
          })
        );
        expect((yield* bea.facts).morphs.smile?.checked).toBe(1);
      })
    )
);

it("a skeleton that isn't what a move expected is a clash", () => {
  const bones = { was: [], now: null };

  const { clashes } = applyAll(emptyForm(false, 0), [
    { points: [], faces: [], names: [], skeleton: bones },
  ]);

  expect(clashes).toEqual([{ what: "settings", id: "skeleton" }]);
});

it.effect("nothing lands on ground that has gone", () =>
  crewed(
    Effect.gen(function* ground() {
      const { ann, bea } = yield* quad;

      yield* ann.commit(
        draft(1, { points: [{ id: "1.4", was: [4, 0, 0], now: null }] })
      );

      for (const late of [
        draft(2, { faces: [face(0, ["1.0", "1.1", "1.4"])] }),
        draft(2, {
          names: [
            {
              name: "eye",
              was: null,
              now: { kind: "group", locked: false, points: ["1.4"] },
            },
          ],
        }),
      ]) {
        refusedAs(yield* Effect.flip(bea.commit(late)), "StaleRevision", "ann");
      }
    })
  )
);

it.effect(
  "putting something older back never takes another agent's name, face or part",
  () =>
    crewed(
      Effect.gen(function* back() {
        const { ann, bea } = yield* quad;
        const eye = { kind: "group", locked: false, points: ["1.0"] } as const;

        yield* bea.commit(
          draft(1, {
            faces: [face(0, square)],
            names: [{ name: "eye", was: null, now: eye }],
            parts: [{ name: "low", was: null, now: { mirror: false } }],
          })
        );

        for (const patch of [
          { faces: [{ id: "2.0", was: square, now: null }] },
          { names: [{ name: "eye", was: eye, now: null }] },
          { parts: [{ name: "low", was: { mirror: false }, now: null }] },
        ]) {
          refusedAs(
            yield* Effect.flip(ann.commit({ ...draft(2, patch), replaces: 1 })),
            "StaleRevision",
            "bea"
          );
        }

        yield* ann.commit(
          draft(2, { faces: [{ id: "2.0", was: square, now: null }] })
        );
      })
    )
);

it.effect("a commit that fails lets the next one through", () =>
  crewed(
    Effect.gen(function* recovers() {
      const file = yield* openFolder;

      const context = yield* Layer.build(
        ledgerLayer({ file, model: "m", agent: "ann" }).pipe(
          Layer.provideMerge(
            EventFile.layer({ file, rules: RULES, writer: "ann" })
          )
        )
      );

      const ledger = Context.get(context, Ledger);
      const blocker = new DatabaseSync(file);

      blocker.exec(
        "CREATE TABLE parents (id INTEGER PRIMARY KEY); CREATE TABLE children (parent INTEGER REFERENCES parents(id) DEFERRABLE INITIALLY DEFERRED); CREATE TRIGGER stop AFTER INSERT ON events BEGIN INSERT INTO children VALUES (99); END"
      );

      const first = yield* Effect.flip(ledger.commit(draft(0, {})));

      refusedAs(first, "StoreBroken");
      blocker.exec("DROP TRIGGER stop");
      blocker.close();
      expect(yield* ledger.commit(draft(0, {}))).toBe(1);
    })
  )
);

const rude = fileURLToPath(new URL("fixtures/messenger.mjs", import.meta.url));

it.live.each([
  ["floods", "stopped with code 1", 10],
  ["ignores", "took too long", 1],
] as const)(
  "a messenger that %s is an unconfirmed message",
  ([mode, why, seconds]) =>
    Effect.gen(function* unconfirmed() {
      const began = yield* Clock.currentTimeMillis;

      const context = yield* Layer.build(
        commandMessenger({
          command: [process.execPath, rude, mode],
          seconds,
        })
      );

      const failure = yield* Effect.flip(
        Context.get(context, Messenger).send(
          Message.make({
            to: "team/bea",
            from: "team/ann",
            request: "one",
            summary: "top",
            body: "",
            model: "m",
            revision: 1,
            place: "",
            picture: null,
          })
        )
      );

      refusedAs(failure, "MessageUnconfirmed");
      expect(failure.message).toContain(why);
      expect((yield* Clock.currentTimeMillis) - began).toBeLessThan(15_000);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
);
