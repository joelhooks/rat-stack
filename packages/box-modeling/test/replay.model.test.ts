import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Context,
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Path,
  Result,
  Schema,
} from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { ModelEngine } from "../src/engine.js";
import type { BoxFailure } from "../src/failures.js";
import {
  BuiltOn,
  CannotDo,
  GoneIds,
  NoSuchCheckpoint,
  NothingToUndo,
  SeamHeld,
  StaleRevision,
  WrongSelection,
} from "../src/failures.js";
import { fakeEngine } from "../src/fake.js";
import { Ledger, ledgerLayer } from "../src/ledger.js";
import type { LandedMove } from "../src/ledger.js";
import { putMesh } from "../src/mesh.js";
import { emptyModel } from "../src/model.js";
import { putMorph } from "../src/morphs.js";
import {
  extrudeParts,
  moveParts,
  openModel,
  removeParts,
  saveCheckpoint,
  saveModel,
  setMirror,
  undoMoves,
} from "../src/moves.js";
import { applyAll } from "../src/patch.js";
import type { Form } from "../src/patch.js";
import { name } from "../src/seams.js";
import { Pick } from "../src/select.js";
import { importPart } from "../src/sharing.js";
import { item } from "../src/vector.js";
import { Workbench } from "../src/workbench.js";
import { memoryFiles } from "./bench.js";

const Turn = Schema.Struct({
  agent: Schema.Literals([0, 1, 2]),
  does: Schema.Literals([
    "move",
    "move",
    "extrude",
    "delete",
    "name",
    "name",
    "undo",
    "undo",
    "keep",
    "go back",
    "save",
    "hand in",
    "morph",
    "import",
    "change rooms",
    "mirror",
    "overlap",
    "build on it",
  ]),
  spot: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 400 })),
  yes: Schema.Boolean,
});

const turns = Arbitrary.array(Arbitrary.schema(Turn), {
  minLength: 4,
  maxLength: 24,
});

const quiet = { picture: false } as const;

const beginning = emptyModel(true, 2);

const plain = (form: Form) => ({
  cage: form.cage,
  points: form.points,
  faces: form.faces,
  homes: form.homes,
  parts: [...form.parts],
  names: [...form.names],
  morphs: [...form.morphs].map(([morph, offsets]) => [morph, [...offsets]]),
  mirror: form.mirror,
  levels: form.levels,
});

const openAgent = Effect.fnUntraced(function* openAgent(
  file: string,
  agent: string
) {
  const files = memoryFiles(new Map());
  const waiting = { entered: Deferred.makeUnsafe<boolean>(), slow: false };
  let leave = Deferred.makeUnsafe<boolean>();

  const engine = Layer.effect(
    ModelEngine,
    ModelEngine.pipe(
      Effect.map((real) =>
        ModelEngine.of({
          ...real,
          edit: Effect.fn("SlowEngine.edit")(function* edit(cage, move) {
            if (waiting.slow) {
              yield* Deferred.succeed(waiting.entered, true);
              yield* Deferred.await(leave);
            }

            return yield* real.edit(cage, move);
          }),
        })
      )
    )
  ).pipe(Layer.provide(fakeEngine().layer));

  files.models.set("box", {
    units: "mm",
    mirror: false,
    verts: [
      [0, 0, 0],
      [4, 0, 0],
      [4, 4, 0],
      [0, 4, 0],
      [0, 0, 4],
      [4, 0, 4],
      [4, 4, 4],
      [0, 4, 4],
    ],
    faces: [
      [3, 2, 1, 0],
      [4, 5, 6, 7],
      [0, 1, 5, 4],
      [1, 2, 6, 5],
      [2, 3, 7, 6],
      [3, 0, 4, 7],
    ],
  });

  const context = yield* Layer.build(
    Workbench.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          engine,
          files.layer,
          ledgerLayer({ file, model: "m", agent })
        )
      )
    )
  );

  const act = <A, E>(work: Effect.Effect<A, E, Workbench>) =>
    work.pipe(Effect.provide(context));

  return {
    agent,
    act,
    whole: act(
      Effect.gen(function* whole() {
        const bench = yield* Workbench;
        const { model } = yield* bench.whole();

        return model;
      })
    ),
    slowly: Effect.fnUntraced(function* slowly<A, E>(
      work: Effect.Effect<A, E, Workbench>
    ) {
      waiting.entered = Deferred.makeUnsafe<boolean>();
      leave = Deferred.makeUnsafe<boolean>();
      waiting.slow = true;

      const running = yield* Effect.forkChild(Effect.result(act(work)));

      yield* Effect.raceFirst(
        Deferred.await(waiting.entered),
        Fiber.await(running)
      );
      waiting.slow = false;

      return {
        finish: Deferred.succeed(leave, true).pipe(
          Effect.andThen(Fiber.join(running))
        ),
      };
    }),
  };
});

type Agent = Effect.Success<ReturnType<typeof openAgent>>;

const readerOf = (file: string) =>
  Layer.build(ledgerLayer({ file, model: "m", agent: "reader" })).pipe(
    Effect.map((context) =>
      Context.get(context, Ledger)
        .since(0)
        .pipe(Effect.map(({ moves }) => moves))
    )
  );

const vertex = (id: string) => [
  Pick.cases.Ids.make({ kind: "vertices", ids: [id] }),
];

const face = (id: string) => [
  Pick.cases.Ids.make({ kind: "faces", ids: [id] }),
];

const written = ({ patch }: LandedMove) => [
  ...patch.points.map(({ id, now }) => ({ key: id, now })),
  ...patch.names.map(({ name: key, now }) => ({ key: `name ${key}`, now })),
  ...(patch.morphs ?? []).flatMap(({ name: morph, points }) =>
    points.map(({ id, now }) => ({ key: `${morph} ${id}`, now }))
  ),
];

const putsBack = ({ did, undoes }: LandedMove) =>
  undoes !== null ||
  did.startsWith("Went back to checkpoint") ||
  did.startsWith("Put in mine");

const erased = (history: readonly LandedMove[]) => {
  const values = new Map<string, { by: string; said: string }[]>();

  return history.flatMap((move) =>
    written(move).flatMap(({ key, now }) => {
      const before = values.get(key) ?? [];
      const said = JSON.stringify(now);
      const last = before.at(-1);

      values.set(key, [...before, { by: move.by, said }]);

      const old =
        before.length < 2
          ? said === "null"
          : before.slice(0, -1).some((one) => one.said === said);

      return putsBack(move) &&
        last !== undefined &&
        last.by !== move.by &&
        last.said !== said &&
        old
        ? [`${move.did}, by ${move.by}, erased ${last.by}'s change to ${key}`]
        : [];
    })
  );
};

const refusals = [
  Schema.is(StaleRevision),
  Schema.is(BuiltOn),
  Schema.is(NothingToUndo),
  Schema.is(NoSuchCheckpoint),
  Schema.is(SeamHeld),
  Schema.is(CannotDo),
  Schema.is(WrongSelection),
  Schema.is(GoneIds),
];

const turned = Effect.fnUntraced(function* turned(
  me: Agent,
  other: Agent,
  { does, spot, yes }: typeof Turn.Type,
  count: number
) {
  const { model, inside } = yield* me.act(
    Workbench.pipe(Effect.flatMap((bench) => bench.current()))
  );

  const by = { x: 0.01 * (count * 2 + 1) };
  const last = Math.max(1, model.points.length);
  const newest = last - 1 - (spot % Math.min(4, last));
  const point = model.points[yes ? newest : spot % last] ?? "0.0";
  const side = model.faces[spot % Math.max(1, model.faces.length)] ?? "0.0";
  const morph = "smile";

  const work: Record<
    typeof does,
    () => Effect.Effect<unknown, typeof BoxFailure.Type, Workbench>
  > = {
    move: () => moveParts({ on: vertex(point), by, ...quiet }),
    extrude: () => extrudeParts({ on: face(side), by, ...quiet }),
    delete: () => removeParts({ on: face(side), how: "delete", ...quiet }),
    name: () =>
      name({
        name: spot % 2 === 0 ? "eye" : "ear",
        on: vertex(point),
        as: "group",
        lock: yes,
        ...quiet,
      }),
    undo: () => undoMoves({ steps: yes ? 1 : 2, ...quiet }),
    keep: () => saveCheckpoint({ name: "c" }),
    "go back": () => undoMoves({ to: "c", ...quiet }),
    save: () => saveModel({ name: "mine", replace: true }),
    "hand in": () => putMesh({ name: "mine", ...quiet }),
    morph: () =>
      putMorph({ morph, offsets: [{ id: point, by: [by.x, 0, 0] }], ...quiet }),
    import: () =>
      importPart({ name: "box", part: yes ? "low" : "high", ...quiet }),
    "change rooms": () =>
      openModel({ part: inside === "low" ? "high" : "low" }),
    mirror: () => setMirror({ mirror: yes, ...quiet }),
    overlap: () => Effect.void,
    "build on it": () => Effect.void,
  };

  if (does === "build on it") {
    const built = yield* Effect.result(me.act(work.extrude()));

    yield* Effect.ignore(other.act(openModel({ part: inside ?? "low" })));

    const { model: now } = yield* other.act(
      Workbench.pipe(Effect.flatMap((bench) => bench.current()))
    );

    const on = vertex(now.points.at(-1 - (spot % 4)) ?? "0.0");

    const theirs = yield* Effect.result(
      other.act(
        yes
          ? name({ name: "knob", on, as: "group", ...quiet })
          : moveParts({ on, by: { y: by.x }, ...quiet })
      )
    );

    return [built, theirs, yield* Effect.result(me.act(work.undo()))];
  }

  if (does !== "overlap") {
    return [yield* Effect.result(me.act(work[does]()))];
  }

  const slow = yield* me.slowly(work.extrude());

  const theirs = yield* Effect.result(
    other.act(moveParts({ on: vertex(point), by: { y: by.x }, ...quiet }))
  );

  const asking = yield* Effect.forkChild(Effect.result(me.whole));

  yield* Effect.yieldNow;

  return [theirs, yield* slow.finish, yield* Fiber.join(asking)];
});

it.effect.prop(
  "whatever several agents do, a newcomer replays the file to the same model, and nobody's move is erased unsaid",
  [turns],
  ([history]) =>
    Effect.gen(function* play() {
      const files = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const folder = yield* files.makeTempDirectoryScoped();
      const file = path.join(folder, "model.sqlite");

      const crew = yield* Effect.all(
        ["ann", "bea", "cyd"].map((agent) => openAgent(file, agent))
      );

      yield* item(crew, 0).act(openModel({ mirror: false, levels: 0 }));

      for (const part of ["low", "high"]) {
        yield* item(crew, 0).act(importPart({ name: "box", part, ...quiet }));
      }

      for (const { act } of crew) {
        yield* act(openModel({ part: "low" }));
      }

      const read = yield* readerOf(file);
      let landed = (yield* read).length;

      for (const [count, turn] of history.entries()) {
        const results = yield* turned(
          item(crew, turn.agent),
          item(crew, (turn.agent + 1) % 3),
          turn,
          count + 1
        );

        const moves = yield* read;

        const failures = results.flatMap((one) =>
          Result.isFailure(one) ? [one.failure] : []
        );

        for (const failure of failures) {
          expect(
            refusals.some((is) => is(failure)),
            String(failure)
          ).toBe(true);
        }

        if (failures.length === results.length) {
          expect(moves.length, `${turn.does} said no, but landed`).toBe(landed);
        }

        landed = moves.length;

        const newcomer = applyAll(
          beginning,
          moves.map(({ patch }) => patch)
        );

        expect(newcomer.clashes, `after ${turn.does}`).toEqual([]);

        for (const { whole } of crew) {
          expect(plain(yield* whole)).toEqual(plain(newcomer.form));
        }

        expect(erased(moves)).toEqual([]);
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  { arbitrary: { runs: 12, size: 24 } }
);
