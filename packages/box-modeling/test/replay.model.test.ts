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

import { isAsItWas, notBy } from "../src/commit-rule.js";
import { ModelEngine } from "../src/engine.js";
import type { BoxFailure } from "../src/failures.js";
import {
  BuiltOn,
  CannotDo,
  GoneIds,
  NoSuchCheckpoint,
  NothingToUndo,
  PointsLocked,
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
import type { SharedState } from "../src/shared-model.js";
import { importPart } from "../src/sharing.js";
import { item } from "../src/vector.js";
import { putSkeleton, putWeights } from "../src/weights.js";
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
    "build on it",
    "bones",
    "weigh",
    "weigh one",
    "old weights",
    "old morph",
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
  skeleton: form.skeleton,
  weights: [...form.weights].map(([part, pulls]) => [part, [...pulls]]),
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
    models: files.models,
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
    Effect.map((context) => {
      const { since, facts } = Context.get(context, Ledger);

      return { read: since(0).pipe(Effect.map(({ moves }) => moves)), facts };
    })
  );

const at = (z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, z, 1];

const vertex = (id: string) => [
  Pick.cases.Ids.make({ kind: "vertices", ids: [id] }),
];

const face = (id: string) => [
  Pick.cases.Ids.make({ kind: "faces", ids: [id] }),
];

const bare = (id: string) => id.replace(/R$/u, "");

const written = ({ patch }: LandedMove) => [
  ...patch.points.map(({ id, now }) => ({ key: id, now })),
  ...patch.faces.map(({ id, now }) => ({ key: `face ${id}`, now })),
  ...patch.names.map(({ name: key, now }) => ({ key: `name ${key}`, now })),
  ...(patch.parts ?? []).map(({ name: key, now }) => ({
    key: `part ${key}`,
    now,
  })),
  ...(patch.morphs ?? []).flatMap(({ name: morph, points }) =>
    points.map(({ id, now }) => ({ key: `${morph} ${id}`, now }))
  ),
  ...(patch.weights ?? []).flatMap(({ part, points }) =>
    points.map(({ id, now }) => ({ key: `weights ${part ?? ""} ${id}`, now }))
  ),
  ...(patch.skeleton === undefined
    ? []
    : [{ key: "skeleton", now: patch.skeleton.now }]),
  ...(patch.settings === undefined
    ? []
    : [{ key: "settings", now: patch.settings.now }]),
];

const seenUpTo = ({ patch, revision }: LandedMove) =>
  Math.min(
    ...[...(patch.morphs ?? []), ...(patch.weights ?? [])].map(
      ({ madeOn = revision }) => madeOn
    )
  );

const putsBack = (move: LandedMove) =>
  move.undoes !== null ||
  move.did.startsWith("Went back to checkpoint") ||
  move.did.startsWith("Put in mine");

interface Said {
  readonly revision: number;
  readonly by: string;
  readonly made: number;
  readonly said: string;
}

const spoken = (
  before: readonly Said[],
  { revision, by, undoes }: LandedMove,
  said: string
): Said => {
  const place = before.findIndex((one) => one.revision === undoes);
  const [earlier] = place > 0 ? before.slice(place - 1, place) : [];

  return {
    revision,
    by: earlier?.by ?? by,
    made: earlier?.made ?? revision,
    said,
  };
};

const erased = (history: readonly LandedMove[]) => {
  const values = new Map<string, Said[]>();

  return history.flatMap((move) =>
    written(move).flatMap(({ key, now }) => {
      const before = values.get(key) ?? [];
      const said = JSON.stringify(now);
      const last = before.at(-1);

      values.set(key, [...before, spoken(before, move, said)]);

      const from =
        before.findLast((one) => one.said === said)?.revision ??
        (said === "null" ? 0 : undefined);

      return last !== undefined &&
        from !== undefined &&
        (putsBack(move) || last.revision > seenUpTo(move)) &&
        last.by !== move.by &&
        last.said !== said &&
        last.made > from
        ? [`${move.did}, by ${move.by}, erased ${last.by}'s change to ${key}`]
        : [];
    })
  );
};

const undermined = (history: readonly LandedMove[]) => {
  const layers = new Map<string, { by: string; point: string }>();
  const values = new Map<string, Said[]>();
  const locks = new Map<string, { by: string; points: readonly string[] }>();

  return history.flatMap((move) => {
    const gone = new Set(
      move.patch.points.flatMap(({ id, now }) => (now === null ? [id] : []))
    );

    const moved = new Set(
      move.patch.points.flatMap(({ id, was }) => (was === null ? [] : [id]))
    );

    const lost = putsBack(move)
      ? [...layers].flatMap(([key, { by, point }]) =>
          by !== move.by && gone.has(point)
            ? [`${move.did}, by ${move.by}, took ${key} from under ${by}`]
            : []
        )
      : [];

    const forced = [...locks].flatMap(([key, { by, points }]) =>
      by !== move.by && points.some((id) => moved.has(id))
        ? [`${move.did}, by ${move.by}, moved ${by}'s locked ${key}`]
        : []
    );

    for (const { name: key, now } of move.patch.names) {
      if (now?.locked === true) {
        locks.set(key, { by: move.by, points: now.points });
      } else {
        locks.delete(key);
      }
    }

    for (const { name: key, points } of [
      ...(move.patch.morphs ?? []),
      ...(move.patch.weights ?? []).map(({ part, points: pulled }) => ({
        name: `weights ${part ?? ""}`,
        points: pulled,
      })),
    ]) {
      for (const { id, now } of points) {
        const layer = `${key} ${id}`;
        const before = values.get(layer) ?? [];
        const mine = spoken(before, move, "");

        values.set(layer, [...before, mine]);

        if (now === null || now.every((value) => value === 0)) {
          layers.delete(layer);
        } else {
          layers.set(layer, { by: mine.by, point: bare(id) });
        }
      }
    }

    return [...lost, ...forced];
  });
};

const boneless = ({ points, skeleton, weights }: Form) => {
  const joints = new Set((skeleton ?? []).map(({ name: joint }) => joint));
  const living = new Set(points);

  return [...weights.values()].flatMap((pulls) =>
    [...pulls].flatMap(([id, shares]) =>
      living.has(bare(id))
        ? shares.flatMap(([joint]) =>
            joints.has(joint) ? [] : [`${id} follows ${joint}`]
          )
        : []
    )
  );
};

const misjudged = (
  history: readonly LandedMove[],
  stamps: (typeof SharedState.Type)["points"]
) => {
  const trails = new Map<string, readonly { by: string; revision: number }[]>();

  const earlier = new Map<
    string,
    readonly { by: string; revision: number }[]
  >();

  for (const { patch, revision, by, undoes } of history) {
    for (const { id } of patch.points) {
      const trail = trails.get(id) ?? [];

      earlier.set(`${id} ${revision}`, trail);
      trails.set(
        id,
        undoes === null
          ? [...trail, { by, revision }]
          : (earlier.get(`${id} ${undoes}`) ?? [])
      );
    }
  }

  return [...trails].flatMap(([id, trail]) =>
    trail.length === 0
      ? []
      : ["ann", "bea", "cyd"].flatMap((agent) => {
          const real = trail.findLast(({ by }) => by !== agent)?.revision;
          const said = notBy(stamps[id], agent)?.changed;

          return real === said
            ? []
            : [`${id} for ${agent}: ${said ?? "none"}, not ${real ?? "none"}`];
        })
  );
};

const wronglySettled = (
  history: readonly LandedMove[],
  stamps: Pick<typeof SharedState.Type, "points" | "faces">
) => {
  const values = new Map<string, { revision: number; said: string }[]>();

  for (const { patch, revision } of history) {
    for (const [table, changes] of [
      ["points", patch.points],
      ["faces", patch.faces],
    ] as const) {
      for (const { id, now } of changes) {
        const key = `${table} ${id}`;

        values.set(key, [
          ...(values.get(key) ?? [{ revision: 0, said: "null" }]),
          { revision, said: JSON.stringify(now) },
        ]);
      }
    }
  }

  return [...values].flatMap(([key, said]) => {
    const [table = "", id = ""] = key.split(" ");
    const stamp = (table === "points" ? stamps.points : stamps.faces)[id];
    const now = said.at(-1)?.said;

    return history.flatMap(({ revision: since }) =>
      isAsItWas(stamp, since) &&
      said.findLast(({ revision }) => revision <= since)?.said !== now
        ? [`${key} isn't as it was at ${since}`]
        : []
    );
  });
};

const refusals = [
  Schema.is(StaleRevision),
  Schema.is(BuiltOn),
  Schema.is(PointsLocked),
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
  const share = 1 / (count + 2);
  const joint = spot % 2 === 0 ? "arm" : "tip";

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
    bones: () =>
      putSkeleton({
        joints: [
          { name: "root", parent: null, rest: at(0) },
          { name: "arm", parent: "root", rest: at(by.x) },
          ...(yes ? [{ name: "tip", parent: "arm", rest: at(4) }] : []),
        ],
      }),
    weigh: () => {
      const { positions } = model.cage;

      me.models.set("skin", {
        units: "mm",
        verts: [],
        faces: [],
        weights: Object.fromEntries(
          model.points.map((id, place) => [
            id,
            (positions[place]?.[2] ?? 0) > 2
              ? [[joint, share] as const, ["root", 1 - share] as const]
              : [["root", 1] as const],
          ])
        ),
      });

      return putWeights({ name: "skin" });
    },
    "weigh one": () => {
      me.models.set("skin", {
        units: "mm",
        verts: [],
        faces: [],
        weights: {
          [point]: [
            [joint, share],
            ["root", 1 - share],
          ],
        },
      });

      return putWeights({ name: "skin", keep_others: true });
    },
    "old weights": () => putWeights({ name: "mine" }),
    "old morph": () =>
      putMorph({
        morph,
        offsets: [{ id: model.points[spot % last] ?? "0.0", by: [1, 0, 0] }],
        made_on: me.models.get("mine")?.version ?? 1,
        ...quiet,
      }),
  };

  if (does === "build on it") {
    const built = yield* Effect.result(
      me.act(yes ? work.extrude() : work.move())
    );

    yield* Effect.ignore(other.act(openModel({ part: inside ?? "low" })));

    const { model: now } = yield* other.act(
      Workbench.pipe(Effect.flatMap((bench) => bench.current()))
    );

    const fresh = now.points.at(-1 - (spot % 4)) ?? "0.0";
    const on = vertex(fresh);

    other.models.set("skin", {
      units: "mm",
      verts: [],
      faces: [],
      weights: { [fresh]: [["root", 1]] },
    });

    const building: readonly Effect.Effect<
      unknown,
      typeof BoxFailure.Type,
      Workbench
    >[] = [
      name({ name: "knob", on, as: "group", lock: yes, ...quiet }),
      moveParts({ on, by: { y: by.x }, ...quiet }),
      putMorph({ morph, offsets: [{ id: fresh, by: [0, by.x, 0] }], ...quiet }),
      putWeights({ name: "skin", keep_others: true }),
    ];

    const theirs = yield* Effect.result(
      other.act(item(building, spot % building.length))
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

      const { read, facts } = yield* readerOf(file);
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

        const stored = yield* facts;

        const wrongs = [
          ...erased(moves),
          ...undermined(moves),
          ...boneless(newcomer.form),
          ...misjudged(moves, stored.points),
          ...wronglySettled(moves, stored),
        ];

        expect(wrongs, wrongs.join("; ")).toHaveLength(0);
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  { arbitrary: { runs: 12, size: 24 } }
);
