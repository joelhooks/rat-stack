// @effect-diagnostics-next-line nodeBuiltinImport:off -- The test needs another process that holds the file's lock.
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { expect, it } from "@effect/vitest";
import { Context, Effect, Layer } from "effect";

import { Ledger, ledgerLayer } from "../src/ledger.js";
import { Pick } from "../src/select.js";
import { Primitive } from "../src/shapes.js";
import { agentIn, crew, crewed, openFolder } from "./crew.js";

const holder = fileURLToPath(new URL("fixtures/holder.mjs", import.meta.url));

const empty = {
  did: "a move",
  patch: { points: [], faces: [], names: [] },
  reads: { points: [], faces: [], names: [] },
  undoes: null,
  place: null,
};

it.live("a commit waits for another process, then lands", () =>
  crewed(
    Effect.gen(function* waits() {
      const file = yield* openFolder;

      const ledger = Context.get(
        yield* Layer.build(ledgerLayer({ file, model: "m", agent: "ann" })),
        Ledger
      );

      expect(yield* ledger.commit({ ...empty, base: 0 })).toBe(1);

      const child = yield* Effect.acquireRelease(
        Effect.sync(() =>
          spawn(process.execPath, [holder, file], {
            stdio: ["ignore", "pipe", "ignore"],
          })
        ),
        (one) =>
          Effect.sync(() => {
            one.kill("SIGKILL");
          })
      );

      yield* Effect.callback<boolean>((resume) => {
        child.stdout.on("data", () => {
          resume(Effect.succeed(true));
        });
      });

      expect(yield* ledger.commit({ ...empty, base: 1 })).toBe(2);
    })
  )
);

it.effect("a broken file is named to those who only answer, too", () =>
  crewed(
    Effect.gen(function* broken() {
      const file = yield* openFolder;
      const ann = yield* agentIn(file, "team/ann", "member");

      yield* ann.must("box_open", { mirror: false, levels: 0 });

      const database = new DatabaseSync(file);

      database.exec("DROP TABLE receipts");
      database.close();
      expect(
        (yield* ann.answer("ReleaseRegion", { region: "top" })).said
      ).toContain("StoreBroken");
    })
  )
);

it.effect("a move that lands but can't be read back says it is in", () =>
  crewed(
    Effect.gen(function* unread() {
      const { ann } = yield* crew;
      const file = yield* openFolder;
      const bea = yield* agentIn(file, "team/bea", "member");

      bea.models.set("upper", ann.models.get("upper") ?? expect.unreachable());
      yield* bea.must("box_open", { mirror: false, levels: 0 });
      yield* bea.must("box_import", {
        name: "upper",
        part: "upper",
        mirror: false,
        picture: false,
      });
      yield* bea.must("box_open", { part: "upper" });

      const database = new DatabaseSync(file);

      database.exec(
        "CREATE TRIGGER spoil AFTER INSERT ON events BEGIN UPDATE events SET event = 'spoiled' WHERE sequence = NEW.sequence; END"
      );
      database.close();

      const moved = yield* bea.call("box_move", {
        on: [Pick.cases.Near.make({ kind: "vertices", at: { x: 5, z: 12 } })],
        by: { x: 1 },
        picture: false,
      });

      expect(moved.said).toContain("The move is in, as version 3");
      expect(moved.said).toContain("Don't send the move again");
    })
  )
);

it.effect(
  "once newer tools have the file, an older process neither writes nor answers",
  () =>
    crewed(
      Effect.gen(function* outdated() {
        const file = yield* openFolder;
        const ann = yield* agentIn(file, "team/ann", "member");
        const old = yield* agentIn(file, "team/bea", "member");

        yield* ann.must("box_open", { mirror: false, levels: 0 });
        yield* old.must("box_open", {});

        const database = new DatabaseSync(file);

        const held = () =>
          JSON.stringify([
            database.prepare("SELECT * FROM states").all(),
            database.prepare("SELECT count(*) AS n FROM events").all(),
            database.prepare("SELECT count(*) AS n FROM receipts").all(),
          ]);

        for (const change of [
          "PRAGMA user_version = 99",
          "DELETE FROM states",
        ]) {
          database.exec(change);

          const before = held();

          for (const [tool, input] of [
            ["box_add", { form: tubeForm, picture: false }],
            ["box_who", {}],
            ["box_open", {}],
          ] as const) {
            const { refused, said } = yield* old.call(tool, input);

            expect(refused, tool).toBe(true);
            expect(said, tool).toContain("restart this tool server");
          }

          expect(
            (yield* old.answer("CheckIn", { doing: "a look", place: null }))
              .said
          ).toContain("OutdatedTools");
          expect(held()).toBe(before);
        }

        database.close();
      })
    )
);

const tubeForm = Primitive.cases.Box.make({ size: { x: 2, y: 2, z: 2 } });

const studio = Effect.gen(function* studio() {
  const file = yield* openFolder;
  const ann = yield* agentIn(file, "team/ann", "member");
  const bea = yield* agentIn(file, "team/bea", "member");

  const director = yield* agentIn(file, "team/director", "director", ["left"]);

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

  yield* ann.must("box_put_morph", {
    morph: "smile",
    offsets: [{ id, by: [0, 0, 1] }],
    picture: false,
  });

  const push = (by: number) =>
    bea.must("box_move", {
      on: [Pick.cases.Ids.make({ kind: "vertices", ids: [id] })],
      by: { x: by },
      picture: false,
    });

  const marks = bea
    .must("box_morphs", { points: true })
    .pipe(Effect.map(({ said }) => said));

  return { bea, director, id, push, marks };
});

it.effect("a mark starts at 0.05 mm, added up over moves", () =>
  crewed(
    Effect.gen(function* limit() {
      const { push, marks } = yield* studio;

      yield* push(0.04);
      expect(yield* marks).toContain('"needsLook":0');
      yield* push(0.02);
      expect(yield* marks).toContain('"needsLook":1');
    })
  )
);

it.effect("a morph's point that is gone is marked as gone", () =>
  crewed(
    Effect.gen(function* gone() {
      const { bea, id, marks } = yield* studio;

      const {
        ids = [],
        verts = [],
        faces = [],
      } = (yield* bea.saved("head")) ?? {};

      const place = ids.indexOf(id);

      const middles = faces
        .filter((face) => face.includes(place))
        .map((face) =>
          [0, 1, 2].map(
            (axis) =>
              face.reduce((sum, one) => sum + (verts[one]?.[axis] ?? 0), 0) /
              face.length
          )
        );

      yield* bea.must("box_remove", {
        on: middles.map(([x = 0, y = 0, z = 0]) =>
          Pick.cases.Near.make({ kind: "faces", at: { x, y, z } })
        ),
        how: "delete",
        picture: false,
      });
      expect(yield* marks).toContain('"why":"gone"');
    })
  )
);

it.effect("a finished review starts again when the part loses a face", () =>
  crewed(
    Effect.gen(function* again() {
      const { bea, director } = yield* studio;

      for (const mix of [{}, { smile: 1 }]) {
        yield* director.must("box_look", { mix, views: ["left"] });
      }

      yield* bea.must("box_remove", {
        on: [Pick.cases.Near.make({ kind: "faces", at: { x: -5, z: 2 } })],
        how: "delete",
        picture: false,
      });

      const late = yield* director.call("box_judge_morph", {
        morph: "smile",
        verdict: "approve",
      });

      expect(late.said).toContain("still to look at");
    })
  )
);
