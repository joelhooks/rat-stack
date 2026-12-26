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

import { isAsItWas, theirsSince } from "../src/commit-rule.js";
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
  VersionNeeded,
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
import { apply, applyAll } from "../src/patch.js";
import type { Form } from "../src/patch.js";
import { name } from "../src/seams.js";
import { Pick } from "../src/select.js";
import type { SharedState } from "../src/shared-model.js";
import { importPart } from "../src/sharing.js";
import { weightsName } from "../src/skin.js";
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
    "withdraw",
    "withdraw",
    "turn over",
    "turn over",
    "fill",
    "guard",
    "try again",
    "take turns",
    "old file",
    "flap",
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

const namesSomebody = Schema.is(
  Schema.Struct({
    _tag: Schema.Literals([
      "StaleRevision",
      "BuiltOn",
      "VersionNeeded",
      "PointsLocked",
    ]),
    by: Schema.String,
  })
);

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

  const blamed: string[] = [];
  const refused: Refusal[] = [];
  const kept = { at: 0 };

  const act = <A, E>(work: Effect.Effect<A, E, Workbench>) =>
    work.pipe(
      Effect.tapError((failure) =>
        Effect.gen(function* note() {
          const undo = Schema.is(BuiltOn)(failure);

          if (
            undo ||
            (Schema.is(StaleRevision)(failure) && failure.yoursSince !== null)
          ) {
            const bench = yield* Workbench;

            yield* Effect.ignore(bench.whole());

            const { revision } = yield* bench.current();

            refused.push({
              by: agent,
              undo,
              at: revision,
              since: kept.at,
              said: String(failure),
            });
          }
        })
      ),
      Effect.provide(context),
      Effect.tapError((failure) =>
        Effect.sync(() => {
          if (namesSomebody(failure) && failure.by === agent) {
            blamed.push(
              `${agent} was told to ask ${agent}: ${String(failure)}`
            );
          }
        })
      )
    );

  return {
    agent,
    models: files.models,
    blamed,
    refused,
    kept,
    blind: new Set<number>(),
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

const keyOf = (corners: readonly string[]) =>
  `hole ${corners.toSorted().join(" ")}`;

const holesIn = (faces: LandedMove["patch"]["faces"]) => {
  const opened = new Set(
    faces.flatMap(({ was }) => (was === null ? [] : [keyOf(was)]))
  );

  const filled = new Set(
    faces.flatMap(({ now }) => (now === null ? [] : [keyOf(now)]))
  );

  return [
    ...[...opened].flatMap((key) =>
      filled.has(key) ? [] : [{ key, now: null }]
    ),
    ...[...filled].flatMap((key) =>
      opened.has(key) ? [] : [{ key, now: "filled" }]
    ),
  ];
};

const written = ({ patch, undoes }: LandedMove) => [
  ...(undoes === null ? holesIn(patch.faces) : []),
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

  return place === 0
    ? { revision, by: "nobody", made: 0, said }
    : {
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
        (putsBack(move) || last.made > seenUpTo(move)) &&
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
  const books = lockBooks(history);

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

    const forced = [...locksAt(books, move.revision - 1)].flatMap(
      ([key, { by, points }]) =>
        by !== move.by && points.some((id) => moved.has(id))
          ? [`${move.did}, by ${move.by}, moved ${by}'s locked ${key}`]
          : []
    );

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

const sideless = ({
  points,
  homes,
  faces,
  cage,
  parts,
  mirror,
  morphs,
  weights,
}: Form) => {
  const sided = new Map<string, boolean>();

  for (const [place] of faces.entries()) {
    const home = homes[place] ?? null;

    for (const corner of cage.faces[place] ?? []) {
      sided.set(
        points[corner] ?? "",
        home === null ? mirror : parts.get(home)?.mirror === true
      );
    }
  }

  return [...morphs, ...weights].flatMap(([layer, held]) =>
    [...held.keys()].flatMap((id) =>
      id.endsWith("R") && sided.get(bare(id)) === false
        ? [`${layer ?? ""} still has ${id}, with the mirror off`]
        : []
    )
  );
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

const keysOf = ({ patch }: LandedMove) => {
  const names = [
    ...patch.names.map(({ name: key }) => `name:${key}`),
    ...(patch.parts ?? []).map(({ name: key }) => `part:${key}`),
    ...(patch.morphs ?? []).map(({ name: key }) => `layer:${key}`),
    ...(patch.weights ?? []).map(({ part }) => `layer:${weightsName(part)}`),
    ...(patch.skeleton === undefined ? [] : ["skeleton:"]),
    ...(patch.settings === undefined ? [] : ["settings:"]),
  ];

  return {
    points: patch.points.map(({ id }) => id),
    faces: patch.faces.map(({ id }) => id),
    names: [...new Set(names)],
  };
};

const standing = (moves: readonly LandedMove[], since: number) => {
  const later = moves.filter(({ revision }) => revision > since);
  const undone = new Set(later.map(({ undoes }) => undoes));

  return later.filter(
    ({ revision, undoes }) =>
      !undone.has(revision) && (undoes === null || undoes <= since)
  );
};

const REMEMBERED = 12;

const misjudged = (
  history: readonly LandedMove[],
  latest: readonly LandedMove[],
  stamps: Pick<typeof SharedState.Type, "points" | "faces" | "names">
) =>
  (["points", "faces", "names"] as const).flatMap((table) => {
    const touching = new Map<string, LandedMove[]>(
      latest.flatMap((move) =>
        keysOf(move)[table].map((id) => [id, []] as const)
      )
    );

    for (const move of history) {
      for (const id of keysOf(move)[table]) {
        touching.get(id)?.push(move);
      }
    }

    return [...touching].flatMap(([id, moves]) =>
      [0, ...moves.map(({ revision }) => revision)].flatMap((since) => {
        const still = standing(moves, since);

        return ["ann", "bea", "cyd"].flatMap((agent) => {
          const real = still.findLast(({ by }) => by !== agent)?.revision;
          const said = theirsSince(stamps[table][id], agent, since)?.changed;
          const careful = moves.length > REMEMBERED && said !== undefined;

          return real === said || careful
            ? []
            : [
                `${id} for ${agent} since ${since}: ${said ?? "none"}, not ${real ?? "none"}`,
              ];
        });
      })
    );
  });

const trampled = (history: readonly LandedMove[], blind: ReadonlySet<number>) =>
  history.flatMap((move, place) =>
    blind.has(move.revision)
      ? keysOf(move).names.flatMap((key) => {
          const before = history
            .slice(0, place)
            .filter((one) => keysOf(one).names.includes(key));

          const theirs = standing(before, 0).findLast(
            ({ by }) => by !== move.by
          );

          return theirs === undefined
            ? []
            : [
                `${move.by} replaced ${key} without a version, over ${theirs.by}'s move ${theirs.revision}`,
              ];
        })
      : []
  );

const tally = (all: Map<string, number>, ids: readonly string[]) => {
  const key = ids.join(" ");

  all.set(key, (all.get(key) ?? 0) + 1);
};

const crowded = ({ points, cage }: Form) => {
  const sides = new Map<string, number>();
  const holes = new Map<string, number>();

  for (const face_ of cage.faces) {
    const corners = face_.map((corner) => points[corner] ?? "");

    tally(holes, corners.toSorted());

    for (const [at_, corner] of corners.entries()) {
      tally(sides, [corner, corners[(at_ + 1) % corners.length] ?? corner]);
    }
  }

  return [
    ...[...sides].flatMap(([key, faces]) =>
      faces > 1 ? [`${faces} faces run the same way along ${key}`] : []
    ),
    ...[...holes].flatMap(([key, faces]) =>
      faces > 1 ? [`there is more than one face on ${key}`] : []
    ),
  ];
};

const crowdWatch = () => {
  const known = new Set<string>();
  let form: Form = beginning;

  return (move: LandedMove) => {
    ({ form } = apply(form, move.patch));

    const fresh = crowded(form).filter((one) => !known.has(one));

    for (const one of fresh) {
      known.add(one);
    }

    return putsBack(move) || move.did.startsWith("Put in patch")
      ? fresh.map((one) => `${move.did}, by ${move.by}: ${one}`)
      : [];
  };
};

interface Lock {
  readonly by: string;
  readonly points: readonly string[];
}

interface Book {
  readonly revision: number;
  readonly locks: ReadonlyMap<string, Lock>;
}

const locksAt = (books: readonly Book[], revision: number) =>
  books.findLast((book) => book.revision <= revision)?.locks ??
  new Map<string, Lock>();

const lockBooks = (history: readonly LandedMove[]) => {
  const books: Book[] = [];

  for (const { patch, revision, by, undoes, replaces } of history) {
    const last = locksAt(books, revision);
    const locks = new Map(last);

    const source = locksAt(
      books,
      undoes === null ? (replaces ?? 0) : undoes - 1
    );

    for (const { name: key, now } of patch.names) {
      if (now?.locked === true) {
        const { points } = now;
        const old = source.get(key);

        const returned =
          old !== undefined && old.points.join(" ") === points.join(" ")
            ? old
            : last.get(key);

        locks.set(key, { by: returned?.by ?? by, points });
      } else {
        locks.delete(key);
      }
    }

    books.push({ revision, locks });
  }

  return books;
};

const wrongHands = (
  history: readonly LandedMove[],
  names: (typeof SharedState.Type)["names"]
) => {
  const locks = locksAt(lockBooks(history), Number.MAX_SAFE_INTEGER);

  const keys = history.flatMap(({ patch }) =>
    patch.names.map(({ name: key }) => key)
  );

  return [...new Set(keys)].flatMap((key) => {
    const real = locks.get(key)?.by ?? "nobody";
    const said = names[`name:${key}`]?.locked ?? "nobody";

    return real === said ? [] : [`${key} is held by ${said}, not ${real}`];
  });
};

interface Refusal {
  readonly by: string;
  readonly undo: boolean;
  readonly at: number;
  readonly since: number;
  readonly said: string;
}

const needless = (
  history: readonly LandedMove[],
  refused: readonly Refusal[]
) =>
  refused.flatMap(({ by, undo, at: seen, since, said }) => {
    const past = history.filter(({ revision }) => revision <= seen);
    const touched = new Map<string, number>();

    for (const move of past) {
      for (const key of Object.values(keysOf(move)).flat()) {
        touched.set(key, (touched.get(key) ?? 0) + 1);
      }
    }

    const mine = standing(past, 0).findLast(
      (move) => move.by === by && move.undoes === null
    );

    const from = undo ? (mine?.revision ?? 0) : since;
    const theirs = standing(past, from).some((move) => move.by !== by);
    const careful = [...touched.values()].some((times) => times > REMEMBERED);

    return theirs || careful
      ? []
      : [`${by} was refused with nothing in the way since ${from}: ${said}`];
  });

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

const revived = (history: readonly LandedMove[]) => {
  const values = new Map<
    string,
    { revision: number; by: string; said: string }[]
  >();

  const undone = new Set<number>();

  return history.flatMap((move) => {
    if (move.undoes !== null) {
      undone.add(move.undoes);
    }

    return written(move).flatMap(({ key, now }) => {
      const before = values.get(key) ?? [];
      const said = JSON.stringify(now);

      values.set(key, [
        ...before,
        { revision: move.revision, by: move.by, said },
      ]);

      const source = before.findLast(
        (one) => one.said === said && one.revision <= (move.replaces ?? 0)
      );

      return move.undoes === null &&
        putsBack(move) &&
        said !== "null" &&
        source !== undefined &&
        source.by !== move.by &&
        undone.has(source.revision)
        ? [
            `${move.did}, by ${move.by}, brought back what ${source.by} withdrew: ${key}`,
          ]
        : [];
    });
  });
};

const refusals = [
  Schema.is(StaleRevision),
  Schema.is(BuiltOn),
  Schema.is(PointsLocked),
  Schema.is(VersionNeeded),
  Schema.is(NothingToUndo),
  Schema.is(NoSuchCheckpoint),
  Schema.is(SeamHeld),
  Schema.is(CannotDo),
  Schema.is(WrongSelection),
  Schema.is(GoneIds),
];

type Work = Effect.Effect<unknown, typeof BoxFailure.Type, Workbench>;

const keepFor = (me: Agent) =>
  saveCheckpoint({ name: "c" }).pipe(
    Effect.tap(({ revision }) =>
      Effect.sync(() => {
        me.kept.at = revision;
      })
    )
  );

interface Scene {
  readonly me: Agent;
  readonly other: Agent;
  readonly inside: string | null;
  readonly point: string;
  readonly side: string;
  readonly by: { readonly x: number };
  readonly spot: number;
  readonly yes: boolean;
  readonly mirror: boolean;
}

const withdrawn = Effect.fnUntraced(function* withdrawn({
  me,
  other,
  inside,
  point,
  side,
  by,
  spot,
  yes,
}: Scene) {
  const theirs = [
    () => moveParts({ on: vertex(point), by: { y: by.x }, ...quiet }),
    () =>
      name({
        name: "fresh",
        on: vertex(point),
        as: "group",
        lock: yes,
        ...quiet,
      }),
    () =>
      putMorph({
        morph: "frown",
        offsets: [{ id: point, by: [0, by.x, 0] }],
        ...quiet,
      }),
    () => removeParts({ on: face(side), how: "delete", ...quiet }),
  ] as const;

  const act = item(theirs, spot % theirs.length);

  yield* Effect.ignore(other.act(openModel({ part: inside ?? "low" })));

  const early = yes ? [] : [yield* Effect.result(other.act(act()))];
  const kept = yield* Effect.result(me.act(keepFor(me)));

  const late = yes ? [yield* Effect.result(other.act(act()))] : [];
  const back = yield* Effect.result(other.act(undoMoves(quiet)));

  const mine = yield* Effect.result(
    me.act(
      spot % 3 === 0
        ? name({ name: "fresh", on: vertex(point), as: "group", ...quiet })
        : moveParts({ on: vertex(point), by, ...quiet })
    )
  );

  const returned = yield* Effect.result(
    me.act(undoMoves({ to: "c", ...quiet }))
  );

  return [...early, kept, ...late, back, mine, returned];
});

const here = Workbench.pipe(Effect.flatMap((bench) => bench.current()));

const blindly = Effect.fnUntraced(function* blindly<A, E>(
  me: Agent,
  work: Effect.Effect<A, E, Workbench>
) {
  const { revision: before } = yield* me.act(here);
  const result = yield* Effect.result(me.act(work));
  const { revision: after } = yield* me.act(here);

  if (Result.isSuccess(result) && after > before) {
    me.blind.add(after);
  }

  return result;
});

const turnedOver = Effect.fnUntraced(function* turnedOver({
  me,
  other,
  inside,
  point,
  by,
  spot,
  yes,
  mirror,
}: Scene) {
  const kept = yield* Effect.result(me.act(keepFor(me)));

  const turnedOn = yield* Effect.result(
    me.act(setMirror({ mirror, ...quiet }))
  );

  yield* Effect.ignore(other.act(openModel({ part: inside ?? "low" })));

  other.models.set("skin", {
    units: "mm",
    verts: [],
    faces: [],
    weights: { [`${point}R`]: [["root", 1]] },
  });

  const { revision } = yield* other.act(here);

  const boned =
    spot % 2 === 0
      ? []
      : [
          yield* Effect.result(
            other.act(
              putSkeleton({
                joints: [{ name: "root", parent: null, rest: at(0) }],
                made_on: revision,
              })
            )
          ),
        ];

  const layer: Work =
    spot % 2 === 0
      ? putMorph({
          morph: "wink",
          offsets: [{ id: `${point}R`, by: [0, by.x, 0] }],
          ...quiet,
        })
      : putWeights({ name: "skin", keep_others: true });

  const theirs = yield* Effect.result(other.act(layer));

  const back = yield* Effect.result(
    me.act(undoMoves(yes ? { to: "c", ...quiet } : quiet))
  );

  return [kept, turnedOn, ...boned, theirs, back];
});

const filledTwice = Effect.fnUntraced(function* filledTwice({
  me,
  other,
  inside,
  side,
  yes,
}: Scene) {
  yield* Effect.ignore(other.act(openModel({ part: inside ?? "low" })));

  const { model: whole } = yield* me.act(here);

  const hole = (whole.cage.faces[whole.faces.indexOf(side)] ?? []).map(
    (corner) => whole.points[corner] ?? ""
  );

  const opened = yield* Effect.result(
    other.act(removeParts({ on: face(side), how: "delete", ...quiet }))
  );

  const saved = yield* Effect.result(
    me.act(saveModel({ name: "patch", replace: true }))
  );

  const file = Result.isSuccess(saved) ? me.models.get("patch") : undefined;
  const corners = hole.map((id) => file?.ids?.indexOf(id) ?? -1);

  if (file === undefined || corners.length === 0 || corners.includes(-1)) {
    return [opened];
  }

  me.models.set("patch", { ...file, faces: [...file.faces, corners] });

  const filled = yield* Effect.result(
    me.act(putMesh({ name: "patch", ...quiet }))
  );

  const { model: full } = yield* me.act(here);
  const fresh = full.faces.find((id) => !whole.faces.includes(id)) ?? "0.0";

  const reopened = yield* Effect.result(
    me.act(removeParts({ on: face(fresh), how: "delete", ...quiet }))
  );

  const first = yield* Effect.result((yes ? other : me).act(undoMoves(quiet)));
  const second = yield* Effect.result((yes ? me : other).act(undoMoves(quiet)));

  return [opened, filled, reopened, first, second];
});

const guarded = Effect.fnUntraced(function* guarded({
  me,
  other,
  inside,
  point,
  spot,
  yes,
}: Scene) {
  yield* Effect.ignore(other.act(openModel({ part: inside ?? "low" })));

  const { model } = yield* me.act(here);
  const elsewhere = model.points[spot % Math.max(1, model.points.length)];

  const lock = (locked: boolean, id = point) =>
    name({
      name: "guard",
      on: vertex(id),
      as: "group",
      lock: locked,
      ...quiet,
    });

  const between = item(
    [
      [],
      [lock(true), lock(false)],
      [lock(false, elsewhere ?? point), undoMoves(quiet)],
      [lock(true), undoMoves(quiet)],
      [lock(true, elsewhere ?? point)],
    ],
    spot % 5
  );

  const theirs = yield* Effect.result(other.act(lock(true)));

  const mine = yield* Effect.forEach(
    [
      keepFor(me),
      lock(false),
      ...between,
      undoMoves(yes ? { to: "c", ...quiet } : quiet),
    ],
    (work) => Effect.result(me.act(work))
  );

  return [theirs, ...mine];
});

const triedAgain = Effect.fnUntraced(function* triedAgain({
  me,
  other,
  inside,
  point,
  by,
  spot,
  yes,
}: Scene) {
  yield* Effect.ignore(other.act(openModel({ part: inside ?? "low" })));

  const smile = (much: number, replaces?: number) =>
    putMorph({
      morph: "smile",
      offsets: [{ id: point, by: [much, 0, 0] }],
      ...(replaces === undefined ? undefined : { replaces }),
      ...quiet,
    });

  const { revision: seen } = yield* other.act(here);

  const theirs = yield* Effect.result(other.act(smile(by.x + 1, seen)));

  const mine = yield* Effect.forEach(
    Array.from({ length: 1 + (spot % 8) }, (_, count) => count),
    (count) =>
      Effect.gen(function* round() {
        const { revision } = yield* me.act(here);

        return [
          yield* Effect.result(me.act(smile(by.x + 2 + count, revision))),
          ...(yes ? [yield* Effect.result(me.act(undoMoves(quiet)))] : []),
        ];
      })
  );

  return [theirs, ...mine.flat(), yield* blindly(me, smile(by.x + 20))];
});

const tookTurns = Effect.fnUntraced(function* tookTurns({
  me,
  other,
  inside,
  point,
  side,
  by,
  spot,
}: Scene) {
  yield* Effect.ignore(other.act(openModel({ part: inside ?? "low" })));

  const push = (much: number) =>
    moveParts({ on: vertex(point), by: { y: much }, ...quiet });

  const first = yield* Effect.result(
    me.act(
      spot % 3 === 2
        ? extrudeParts({ on: face(side), by, ...quiet })
        : push(by.x)
    )
  );

  const { model } = yield* me.act(here);
  const on = spot % 3 === 2 ? (model.points.at(-1) ?? point) : point;

  const mark = (id: string, lock: boolean) =>
    name({ name: "turn", on: vertex(id), as: "group", lock, ...quiet });

  const theirs = yield* Effect.result(
    other.act<unknown, typeof BoxFailure.Type>(
      spot % 3 === 0 ? push(by.x * 2) : mark(on, spot % 3 === 1)
    )
  );

  const mine = yield* Effect.result(
    me.act<unknown, typeof BoxFailure.Type>(
      spot % 3 === 0 ? push(by.x * 3) : mark(model.points[0] ?? point, false)
    )
  );

  return [
    first,
    theirs,
    mine,
    yield* Effect.result(me.act(undoMoves(quiet))),
    yield* Effect.result(me.act(undoMoves(quiet))),
  ];
});

const oldFile = Effect.fnUntraced(function* oldFile({
  me,
  other,
  inside,
  side,
  yes,
}: Scene) {
  yield* Effect.ignore(other.act(openModel({ part: inside ?? "low" })));

  const saved = yield* Effect.result(
    me.act(saveModel({ name: "mine", replace: true }))
  );

  const opened = yield* Effect.result(
    other.act(removeParts({ on: face(side), how: "delete", ...quiet }))
  );

  const back = yes ? [yield* Effect.result(other.act(undoMoves(quiet)))] : [];

  return [
    saved,
    opened,
    ...back,
    yield* Effect.result(me.act(putMesh({ name: "mine", ...quiet }))),
  ];
});

const flapped = Effect.fnUntraced(function* flapped({
  me,
  other,
  inside,
  side,
  yes,
}: Scene) {
  yield* Effect.ignore(other.act(openModel({ part: inside ?? "low" })));

  const { model: whole } = yield* me.act(here);

  const edge = (whole.cage.faces[whole.faces.indexOf(side)] ?? [])
    .slice(0, 2)
    .map((corner) => whole.points[corner] ?? "");

  const opened = yield* Effect.result(
    me.act(removeParts({ on: face(side), how: "delete", ...quiet }))
  );

  const saved = yield* Effect.result(
    other.act(saveModel({ name: "patch", replace: true }))
  );

  const file = Result.isSuccess(saved) ? other.models.get("patch") : undefined;
  const ids = file?.ids ?? [];
  const corners = edge.map((id) => ids.indexOf(id));

  if (file === undefined || corners.length < 2 || corners.includes(-1)) {
    return [opened, saved];
  }

  other.models.set("patch", {
    ...file,
    ids: [...ids, "new"],
    verts: [...file.verts, [9, 9, 9]],
    faces: [...file.faces, [...corners, ids.length]],
  });

  const added = yield* Effect.result(
    other.act(putMesh({ name: "patch", ...quiet }))
  );

  const { model: flapping } = yield* other.act(here);
  const flap = flapping.faces.find((id) => !whole.faces.includes(id)) ?? "0.0";

  const cut = yield* Effect.result(
    other.act(removeParts({ on: face(flap), how: "delete", ...quiet }))
  );

  const first = yield* Effect.result((yes ? me : other).act(undoMoves(quiet)));
  const second = yield* Effect.result((yes ? other : me).act(undoMoves(quiet)));

  return [opened, saved, added, cut, first, second];
});

const scenes: Partial<
  Record<
    (typeof Turn.Type)["does"],
    (
      scene: Scene
    ) => Effect.Effect<
      readonly Result.Result<unknown, typeof BoxFailure.Type>[],
      typeof BoxFailure.Type
    >
  >
> = {
  withdraw: withdrawn,
  "turn over": turnedOver,
  fill: filledTwice,
  guard: guarded,
  "try again": triedAgain,
  "take turns": tookTurns,
  "old file": oldFile,
  flap: flapped,
};

const turned = Effect.fnUntraced(function* turned(
  me: Agent,
  other: Agent,
  { does, spot, yes }: typeof Turn.Type,
  count: number
) {
  const { model, inside, revision } = yield* me.act(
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
  const knowing = yes ? { replaces: revision } : {};

  const across =
    model.mirror &&
    (model.cage.positions[model.points.indexOf(point)]?.[0] ?? 0) > 0
      ? `${point}R`
      : point;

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
    keep: () => keepFor(me),
    "go back": () => undoMoves({ to: "c", ...quiet }),
    save: () => saveModel({ name: "mine", replace: true }),
    "hand in": () => putMesh({ name: "mine", ...quiet }),
    morph: () =>
      putMorph({
        morph,
        offsets: [{ id: across, by: [by.x, 0, 0] }],
        ...knowing,
        ...quiet,
      }),
    import: () =>
      importPart({ name: "box", part: yes ? "low" : "high", ...quiet }),
    "change rooms": () =>
      openModel({ part: inside === "low" ? "high" : "low" }),
    mirror: () => setMirror({ mirror: yes, ...quiet }),
    overlap: () => Effect.void,
    "build on it": () => Effect.void,
    withdraw: () => Effect.void,
    "turn over": () => Effect.void,
    fill: () => Effect.void,
    guard: () => Effect.void,
    "try again": () => Effect.void,
    "take turns": () => Effect.void,
    "old file": () => Effect.void,
    flap: () => Effect.void,
    bones: () =>
      putSkeleton({
        joints: [
          { name: "root", parent: null, rest: at(0) },
          { name: "arm", parent: "root", rest: at(by.x) },
          ...(yes ? [{ name: "tip", parent: "arm", rest: at(4) }] : []),
        ],
        ...(spot % 3 === 0 ? undefined : { made_on: revision }),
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

      return putWeights({ name: "skin", ...knowing });
    },
    "weigh one": () => {
      me.models.set("skin", {
        units: "mm",
        verts: [],
        faces: [],
        weights: {
          [across]: [
            [joint, share],
            ["root", 1 - share],
          ],
        },
      });

      return putWeights({ name: "skin", keep_others: true, ...knowing });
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

  const scene = {
    me,
    other,
    inside,
    point,
    side,
    by,
    spot,
    yes,
    mirror: !model.mirror,
  };

  const play = scenes[does];

  if (play !== undefined) {
    return yield* play(scene);
  }

  if (does !== "overlap") {
    const versioned =
      does === "bones"
        ? spot % 3 !== 0
        : yes || !["morph", "weigh", "weigh one"].includes(does);

    return [
      yield* versioned
        ? Effect.result(me.act(work[does]()))
        : blindly(me, work[does]()),
    ];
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
      const crowdsIn = crowdWatch();
      const first = yield* read;
      let landed = first.length;

      expect(first.flatMap(crowdsIn)).toEqual([]);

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

        const latest = moves.slice(landed);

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
          ...revived(moves),
          ...sideless(newcomer.form),
          ...boneless(newcomer.form),
          ...misjudged(moves, latest, stored),
          ...trampled(moves, new Set(crew.flatMap(({ blind }) => [...blind]))),
          ...latest.flatMap(crowdsIn),
          ...wrongHands(moves, stored.names),
          ...crew.flatMap(({ blamed }) => blamed),
          ...crew.flatMap(({ refused }) => needless(moves, refused.splice(0))),
          ...wronglySettled(moves, stored),
        ];

        expect(wrongs, wrongs.join("; ")).toHaveLength(0);
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  { arbitrary: { runs: 12, size: 24 } }
);
