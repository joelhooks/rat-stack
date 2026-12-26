import {
  Clock,
  Context,
  Effect,
  Layer,
  Match,
  Option,
  Ref,
  Semaphore,
} from "effect";
import { Base64 } from "effect/encoding";
import { encode } from "fast-png";

import { countsOf, emptyCage, positionOf, topologyOf } from "./cage.js";
import type { Edge, Topology } from "./cage.js";
import type { Canvas } from "./canvas.js";
import type { MoveReply, Picture } from "./contracts.js";
import type { EngineMove } from "./engine.js";
import { ModelEngine } from "./engine.js";
import {
  BuiltOn,
  CannotDo,
  NoModel,
  NothingToUndo,
  RegionClaimed,
  SeamHeld,
  SeamNeedsBoth,
  StaleRevision,
  WrongSelection,
} from "./failures.js";
import type { BoxFailure } from "./failures.js";
import { AUTOSAVE, BenchFiles } from "./files.js";
import { Ledger } from "./ledger.js";
import type { CommitRefusal, Draft, LandedMove } from "./ledger.js";
import { drawLook, gapsOf, noTint } from "./look.js";
import type { Landmark, LookOptions, Mark, Scene } from "./look.js";
import { absorb, emptyModel } from "./model.js";
import type { Model } from "./model.js";
import type { OutlineGap, Trust } from "./outline.js";
import { toPart } from "./part.js";
import { applyAll, invert } from "./patch.js";
import type { Form } from "./patch.js";
import { assembled, pieceChange, pieceOf } from "./piece.js";
import type { Plate } from "./plate.js";
import { readsOf } from "./reads.js";
import {
  convert,
  findNamed,
  namesOf,
  nothing,
  resolvePicks,
  settledNames,
  summarise,
  verticesOf,
} from "./select.js";
import type { Kind, NamedSelection, Pick as Picked, Point } from "./select.js";
import { StoreBroken } from "./store-failures.js";
import { boundsOf, distance, fine, item, mean, roundVec } from "./vector.js";
import type { Vec3 } from "./vector.js";
import type { PlateView, View } from "./view.js";

export interface Bench {
  readonly revision: number;
  readonly inside: string | null;
  readonly model: Model;
  readonly log: readonly LandedMove[];
  readonly mine: readonly LandedMove[];
  readonly choices: ReadonlyMap<number, NamedSelection>;
  readonly checkpoints: ReadonlyMap<string, Form>;
  readonly look: typeof LookOptions.Type;
}

export interface Pictures {
  readonly plates: ReadonlyMap<typeof PlateView.Type, Plate>;
  readonly landmarks: readonly (typeof Landmark.Type)[];
  readonly marks: readonly Mark[];
  readonly trust: readonly (typeof Trust.Type)[];
}

const beginning = emptyModel(true, 2);

const SMALL_PANEL = 320;

const GAP_CELLS = 300;

export interface Change {
  readonly did: string;
  readonly model: Model;
  readonly furthest?: number;
  readonly movesLocked?: boolean;
  readonly notes?: readonly string[];
}

export const folded = (
  point: typeof Point.Type,
  mirror: boolean
): typeof Point.Type =>
  mirror && point.x !== undefined && point.x < 0
    ? { ...point, x: -point.x }
    : point;

export const foldPick = (
  pick: typeof Picked.Type,
  mirror: boolean
): typeof Picked.Type =>
  "at" in pick ? { ...pick, at: folded(pick.at, mirror) } : pick;

export const pairsOf = (topology: Topology, edges: readonly number[]) =>
  edges.map((edge): Edge => item(topology.edges, edge));

const middleOfAll = (model: Model): Vec3 | null => {
  const points = verticesOf(topologyOf(model.cage), model.selected).map(
    (vertex) => positionOf(model.cage, vertex)
  );

  return points.length === 0 ? null : roundVec(mean(points));
};

const isStill = (patch: LandedMove["patch"]) =>
  patch.points.length === 0 &&
  patch.faces.length === 0 &&
  patch.names.length === 0 &&
  patch.parts === undefined &&
  patch.settings === undefined;

interface CaughtUp {
  readonly next: Bench;
  readonly clashes: readonly string[];
}

const caughtUp = (
  open: Bench,
  moves: readonly LandedMove[],
  me: string
): CaughtUp => {
  if (moves.length === 0) {
    return { next: open, clashes: [] };
  }

  const chosen = namesOf(open.model, open.model.selected);

  const landed = applyAll(
    open.model,
    moves.map(({ patch }) => patch)
  );

  let mine = [...open.mine];

  for (const move of moves) {
    if (move.by === me) {
      mine =
        move.undoes === null
          ? [...mine, move]
          : mine.filter(({ revision }) => revision !== move.undoes);
    }
  }

  const next: Bench = {
    ...open,
    revision: moves.at(-1)?.revision ?? open.revision,
    model: { ...landed.form, selected: findNamed(landed.form, chosen) },
    log: [...open.log, ...moves],
    mine,
  };

  return {
    next,
    clashes: landed.clashes.map(({ what, id }) => `${what} ${id}`),
  };
};

const shiftedLock = (before: Model, after: Model) => {
  const places = new Map(
    after.points.map((id, vertex) => [id, positionOf(after.cage, vertex)])
  );

  const shifted = [...before.names].flatMap(([name, { locked, vertices }]) => {
    const count = vertices.filter((vertex) => {
      const now = places.get(item(before.points, vertex));

      return (
        now === undefined ||
        distance(now, positionOf(before.cage, vertex)) > 1e-9
      );
    }).length;

    return locked && count > 0 ? [{ name, count }] : [];
  });

  return shifted[0];
};

const TOLD = 300;

const NAMED = 20;

const touchedBy = (before: Model, after: Model, seam: number) => {
  const places = new Map(
    before.points.map((id, vertex) => [id, positionOf(before.cage, vertex)])
  );

  const moved = after.points
    .flatMap((id, vertex) => {
      const was = places.get(id);
      const now = positionOf(after.cage, vertex);
      const mm = was === undefined ? 0 : distance(was, now);

      return mm === 0 ? [] : [{ id, now, mm }];
    })
    .toSorted((a, b) => b.mm - a.mm);

  const { min, max } = boundsOf(moved.map(({ now }) => now));

  return moved.length === 0
    ? undefined
    : {
        points: moved.length,
        from: roundVec(min),
        to: roundVec(max),
        seam,
        furthest: moved
          .slice(0, NAMED)
          .map(({ id, mm }) => ({ id, mm: fine(mm) })),
        rest: moved.slice(NAMED, TOLD).map(({ id }) => id),
      };
};

const entered = (open: Bench): Bench => {
  const { inside, model } = open;

  if (inside === null && model.parts.size === 0) {
    return open;
  }

  return {
    ...open,
    model: pieceOf(model, inside),
    checkpoints: new Map(
      [...open.checkpoints].map(([name, form]) => [
        name,
        pieceOf({ ...form, selected: nothing }, inside),
      ])
    ),
  };
};

const smallLook = (
  scene: Scene,
  options: typeof LookOptions.Type
): typeof LookOptions.Type => {
  const loaded = [...scene.plates.keys()];

  const views: readonly (typeof View.Type)[] =
    options.views ??
    (loaded.length > 0
      ? loaded.slice(0, 3)
      : ["front", "left", "three_quarter"]);

  const [style = "cage"] = options.styles ?? [];

  return {
    ...options,
    views,
    styles: [style],
    panel: Math.min(options.panel ?? SMALL_PANEL, SMALL_PANEL),
  };
};

const makeWorkbench = Effect.gen(function* makeWorkbench() {
  const engine = yield* ModelEngine;
  const files = yield* BenchFiles;
  const ledger = yield* Ledger;
  const bench = yield* Ref.make<Option.Option<Bench>>(Option.none());

  const pictures = yield* Ref.make<Pictures>({
    plates: new Map(),
    landmarks: [],
    marks: [],
    trust: [],
  });

  const turnstile = yield* Semaphore.make(1);
  const counter = yield* Ref.make(0);
  const opened = yield* Clock.currentTimeMillis;

  const current = Effect.fnUntraced(function* current() {
    const open = yield* Ref.get(bench);

    return Option.isSome(open) ? open.value : yield* new NoModel();
  });

  const keep = Effect.fnUntraced(function* keep(next: Bench) {
    yield* Ref.set(bench, Option.some(next));

    if (next.model.cage.faces.length > 0 && !ledger.shared) {
      yield* files
        .writeModel(AUTOSAVE, toPart(next.model), true)
        .pipe(Effect.ignore);
    }
  });

  const toPicture = Effect.fnUntraced(function* toPicture(
    canvas: Canvas,
    label: string
  ): Effect.fn.Return<typeof Picture.Type> {
    const bytes = encode({
      width: canvas.width,
      height: canvas.height,
      data: canvas.pixels,
      channels: 3,
      depth: 8,
    });

    const place = yield* Ref.updateAndGet(counter, (count) => count + 1);

    const file = yield* files.keepPicture(
      `${opened.toString(36)}-${String(place).padStart(4, "0")}-${label}.png`,
      bytes
    );

    return { mediaType: "image/png", base64: Base64.encode(bytes), file };
  });

  const sceneOf = Effect.fnUntraced(function* sceneOf(model: Model) {
    const loaded = yield* Ref.get(pictures);

    const surface =
      model.cage.faces.length === 0
        ? emptyCage
        : yield* engine.surface(model.cage, {
            mirror: model.mirror,
            levels: model.levels,
          });

    const scene: Scene = { ...loaded, model, surface, tint: noTint };

    return scene;
  });

  const reply = Effect.fnUntraced(function* reply(
    before: Model,
    after: Bench,
    change: Omit<Change, "model">,
    wantsPicture: boolean,
    began: number
  ): Effect.fn.Return<typeof MoveReply.Type, typeof BoxFailure.Type> {
    const { model, revision } = entered(after);
    const counts = countsOf(model.cage);
    const was = countsOf(before.cage);
    const loaded = yield* Ref.get(pictures);
    const wanted = wantsPicture && model.cage.faces.length > 0;
    const scene = wanted ? yield* sceneOf(model) : undefined;
    const gaps = scene === undefined ? [] : gapsOf(scene, GAP_CELLS);

    const gapFor = (
      view: typeof PlateView.Type,
      form: (typeof OutlineGap.Type)["form"]
    ) =>
      gaps.find((gap) => gap.view === view && gap.form === form)?.meanMm ??
      null;

    const facts: typeof MoveReply.Type = {
      did: change.did,
      revision,
      counts,
      added: {
        vertices: counts.vertices - was.vertices,
        faces: counts.faces - was.faces,
      },
      selection:
        model.selected.ids.length === 0
          ? null
          : summarise(model, topologyOf(model.cage), model.selected),
      gaps:
        scene === undefined
          ? []
          : [...loaded.plates.keys()].map((view) => ({
              view,
              cageMm: gapFor(view, "cage"),
              smoothMm: gapFor(view, "smooth"),
              missingMm:
                gaps.find((gap) => gap.view === view && gap.form === "smooth")
                  ?.missing.meanMm ?? null,
            })),
      notes: [
        ...(change.notes ?? []),
        ...(counts.triangles + counts.ngons > was.triangles + was.ngons
          ? [
              `The model now has faces that aren't quads: ${counts.triangles} with 3 sides, ${counts.ngons} with more than 4`,
            ]
          : []),
      ],
    };

    const own = new Set(model.points);

    const seam =
      revision === began
        ? 0
        : (after.log.at(-1)?.patch.points ?? []).filter(
            (one) => one.was !== null && one.now !== null && !own.has(one.id)
          ).length;

    const touched =
      revision === began ? undefined : touchedBy(before, model, seam);

    const told = touched === undefined ? facts : { ...facts, touched };

    const measured =
      change.furthest === undefined
        ? told
        : { ...told, furthestMm: fine(change.furthest) };

    if (scene === undefined) {
      return measured;
    }

    const picture = yield* toPicture(
      drawLook(scene, smallLook(scene, after.look), gaps),
      "move"
    );

    return { ...measured, picture };
  });

  const land = Effect.fnUntraced(function* land(
    before: Model,
    next: Bench,
    change: Omit<Change, "model">,
    picture?: boolean,
    began?: number
  ) {
    const answer = yield* reply(
      before,
      next,
      change,
      picture ?? true,
      began ?? next.revision
    );

    yield* keep(next);

    return answer;
  });

  const catchUp = Effect.fnUntraced(function* catchUp(open: Bench) {
    const moves = yield* ledger.fresh;
    const { next, clashes } = caughtUp(open, moves, ledger.agent);

    if (clashes.length > 0) {
      return yield* new StoreBroken({
        cause: `The history doesn't fit the model at ${clashes.slice(0, 5).join(", ")}.`,
      });
    }

    yield* Ref.set(bench, Option.some(next));

    return next;
  });

  const newest = Effect.fnUntraced(function* newest() {
    return yield* catchUp(yield* current());
  });

  const freshPicture = Effect.fnUntraced(function* freshPicture(open: Bench) {
    const now = entered(yield* catchUp(open));

    if (now.model.cage.faces.length === 0) {
      return null;
    }

    const scene = yield* sceneOf(now.model);

    const { file } = yield* toPicture(
      drawLook(scene, smallLook(scene, now.look), []),
      "refused"
    );

    return file;
  });

  const refused = Effect.fnUntraced(function* refused(
    open: Bench,
    refusal: CommitRefusal
  ) {
    const picture = yield* freshPicture(open);

    return yield* Match.valueTags(refusal, {
      StaleRevision: ({ by, did, revision, parts }) =>
        Effect.fail(new StaleRevision({ by, did, revision, parts, picture })),
      RegionClaimed: ({ by, region, until }) =>
        Effect.fail(new RegionClaimed({ by, region, until, picture })),
      SeamNeedsBoth: ({ seam, waitingFor }) =>
        Effect.fail(new SeamNeedsBoth({ seam, waitingFor, picture })),
      BuiltOn: ({ by, did, revision }) =>
        Effect.fail(new BuiltOn({ by, did, revision, picture })),
      Unknown: ({ what }) =>
        Effect.fail(
          new CannotDo({ move: "The move", why: `there is no ${what}.` })
        ),
    });
  });

  const commit = Effect.fnUntraced(function* commit(
    open: Bench,
    draft: Pick<Draft, "did" | "patch" | "undoes" | "place">,
    looked: readonly number[]
  ) {
    return yield* ledger
      .commit({
        ...draft,
        base: open.revision,
        reads:
          draft.undoes === null
            ? readsOf(open.model, draft.patch, looked)
            : { points: [], faces: [], names: [] },
      })
      .pipe(
        Effect.catchTag(
          [
            "StaleRevision",
            "RegionClaimed",
            "SeamNeedsBoth",
            "BuiltOn",
            "Unknown",
          ],
          (refusal) => refused(open, refusal)
        )
      );
  });

  const commitChange = Effect.fnUntraced(function* commitChange(
    open: Bench,
    before: Model,
    { did, model, movesLocked = false }: Change
  ) {
    const shifted = movesLocked ? undefined : shiftedLock(before, model);

    if (shifted !== undefined) {
      return yield* new SeamHeld({
        ring: shifted.name,
        points: shifted.count,
      });
    }

    const patch = pieceChange(open.model, open.inside, before, model);
    const chosen = namesOf(model, model.selected);

    if (isStill(patch)) {
      return {
        ...open,
        model: { ...open.model, selected: findNamed(open.model, chosen) },
      };
    }

    const revision = yield* commit(
      open,
      { did, patch, undoes: null, place: middleOfAll(model) },
      []
    );

    const next = yield* catchUp(open);

    return {
      ...next,
      model: {
        ...next.model,
        selected: findNamed(next.model, settledNames(chosen, revision)),
      },
      choices: new Map(next.choices).set(
        revision,
        namesOf(open.model, open.model.selected)
      ),
    };
  });

  const change = Effect.fn("Workbench.change")(function* change(
    picture: boolean | undefined,
    run: (
      model: Model,
      topology: Topology,
      open: Bench
    ) => Effect.Effect<Change, typeof BoxFailure.Type>
  ) {
    const open = yield* newest();
    const inner = entered(open);

    if (inner.model.cage.faces.length === 0 && open.model.parts.size > 0) {
      return yield* new CannotDo({
        move: "A change here",
        why: `this model is made of parts, and you aren't inside one. Open one with box_open and part: ${[...open.model.parts.keys()].join(", ")}.`,
      });
    }

    const made = yield* run(inner.model, topologyOf(inner.model.cage), inner);

    return yield* land(
      inner.model,
      yield* commitChange(open, inner.model, made),
      made,
      picture,
      open.revision
    );
  }, turnstile.withPermits(1));

  const reading = <A, E, R>(
    use: (open: Bench, topology: Topology) => Effect.Effect<A, E, R>
  ) =>
    newest().pipe(
      Effect.map(entered),
      Effect.flatMap((open) => use(open, topologyOf(open.model.cage))),
      turnstile.withPermits(1)
    );

  const keptPicture = Effect.fnUntraced(function* keptPicture(label: string) {
    const open = entered(yield* newest());

    if (open.model.cage.faces.length === 0) {
      return null;
    }

    const scene = yield* sceneOf(open.model);

    const { file } = yield* toPicture(
      drawLook(scene, smallLook(scene, open.look), []),
      label
    );

    return file;
  }, turnstile.withPermits(1));

  const adjust = Effect.fn("Workbench.adjust")(function* adjust(
    picture: boolean | undefined,
    run: (
      open: Bench,
      topology: Topology
    ) => Effect.Effect<
      { readonly bench: Bench; readonly change: Omit<Change, "model"> },
      typeof BoxFailure.Type
    >
  ) {
    const open = yield* newest();
    const inner = entered(open);
    const made = yield* run(inner, topologyOf(inner.model.cage));
    const chosen = namesOf(made.bench.model, made.bench.model.selected);

    const next: Bench = {
      ...made.bench,
      model: { ...open.model, selected: findNamed(open.model, chosen) },
      checkpoints: new Map(
        [...made.bench.checkpoints].map(([name, form]) => [
          name,
          form === inner.model
            ? open.model
            : (open.checkpoints.get(name) ?? open.model),
        ])
      ),
    };

    return yield* land(inner.model, next, made.change, picture);
  }, turnstile.withPermits(1));

  const rewind = Effect.fn("Workbench.rewind")(function* rewind(
    steps: number,
    picture: boolean | undefined
  ) {
    const open = yield* newest();

    if (open.mine.length < steps) {
      return yield* new NothingToUndo({ steps, available: open.mine.length });
    }

    let now = open;

    for (const { patch, revision, did } of open.mine
      .slice(-steps)
      .toReversed()) {
      yield* commit(
        now,
        {
          did: `Took back: ${did}`,
          patch: invert(patch),
          undoes: revision,
          place: null,
        },
        []
      );
      const next = yield* catchUp(now);
      const chosen = next.choices.get(revision);

      now =
        chosen === undefined
          ? next
          : {
              ...next,
              model: {
                ...next.model,
                selected: findNamed(next.model, chosen),
              },
            };
    }

    const did = `Took back ${steps} ${steps === 1 ? "move" : "moves"}`;

    return yield* land(
      entered(open).model,
      now,
      { did },
      picture,
      open.revision
    );
  }, turnstile.withPermits(1));

  const pick = Effect.fnUntraced(function* pick(
    open: Bench,
    topology: Topology,
    on: readonly (typeof Picked.Type)[] | undefined
  ) {
    const { model } = open;

    return yield* resolvePicks(
      model,
      topology,
      model.selected,
      (on ?? []).map((one) => foldPick(one, model.mirror))
    );
  });

  const pickAs = Effect.fnUntraced(function* pickAs(
    open: Bench,
    topology: Topology,
    on: readonly (typeof Picked.Type)[] | undefined,
    kind: typeof Kind.Type,
    move: string
  ) {
    const found = yield* pick(open, topology, on);
    const wanted = convert(topology, found, kind);

    return wanted.ids.length === 0
      ? yield* new WrongSelection({ move, needs: `whole ${kind}` })
      : wanted;
  });

  const edit = Effect.fnUntraced(function* edit(
    model: Model,
    move: typeof EngineMove.Type,
    did: string,
    show: typeof Kind.Type | "nothing"
  ) {
    const edited = yield* engine.edit(model.cage, move);

    const { model: next, lost } = absorb(
      model,
      edited,
      show === "faces" ? "faces" : "vertices"
    );

    const held = lost.find(({ locked }) => locked);

    if (held !== undefined) {
      return yield* new SeamHeld({ ring: held.name, points: held.count });
    }

    if (next.cage.faces.length === 0) {
      return yield* new CannotDo({
        move: did,
        why: "it would leave no faces at all.",
      });
    }

    const selected = Match.value(show).pipe(
      Match.when("nothing", () => nothing),
      Match.when("edges", () =>
        convert(topologyOf(next.cage), next.selected, "edges")
      ),
      Match.orElse(() => next.selected)
    );

    return { ...next, selected };
  });

  const look = Effect.fn("Workbench.look")(function* look(
    options: typeof LookOptions.Type
  ) {
    const open = yield* newest();
    const { parts } = open.model;
    const around = options.around ?? (parts.size > 0 && open.inside === null);

    const scene = yield* sceneOf(
      around ? assembled(open.model) : entered(open).model
    );

    const gaps = gapsOf(scene, GAP_CELLS);
    const picture = yield* toPicture(drawLook(scene, options, gaps), "look");

    yield* Ref.set(bench, Option.some({ ...open, look: options }));

    return { revision: open.revision, gaps, picture };
  }, turnstile.withPermits(1));

  const start = Effect.fn("Workbench.start")(function* start(
    model: Model,
    did: string,
    joins: boolean,
    part?: string
  ) {
    const before = yield* Ref.get(bench);
    const blank = emptyModel(model.mirror, model.levels);

    const open = yield* catchUp(
      Option.getOrElse(before, (): Bench => ({
        revision: 0,
        inside: null,
        model: beginning,
        log: [],
        mine: [],
        choices: new Map(),
        checkpoints: new Map(),
        look: {},
      }))
    );

    if (part !== undefined) {
      const inside: Bench = { ...open, inside: part };

      return open.model.parts.has(part)
        ? yield* land(blank, inside, {
            did: `Went into ${part}, at revision ${open.revision}`,
          })
        : yield* new CannotDo({
            move: `Going into ${part}`,
            why: `this model's parts are: ${[...open.model.parts.keys()].join(", ") || "none"}.`,
          });
    }

    if (ledger.shared && open.model.cage.faces.length > 0) {
      return joins
        ? yield* land(blank, open, {
            did: `Joined ${ledger.name} at revision ${open.revision}`,
            notes:
              open.model.parts.size === 0
                ? []
                : [
                    `Its parts are ${[...open.model.parts.keys()].join(", ")}. Go into one with box_open and part.`,
                  ],
          })
        : yield* new CannotDo({
            move: "Opening another model here",
            why: "this file is shared, and that would replace everyone's work. Use box_import to add a part to it.",
          });
    }

    const whole: Bench = { ...open, inside: null };

    return yield* land(
      blank,
      yield* commitChange(whole, whole.model, { did, model }),
      { did }
    );
  }, turnstile.withPermits(1));

  const addPart = Effect.fn("Workbench.addPart")(function* addPart(
    part: string,
    model: Model,
    did: string,
    picture: boolean | undefined
  ) {
    const open = yield* newest();

    if (open.model.parts.has(part)) {
      return yield* new CannotDo({
        move: `Adding ${part}`,
        why: "this model already has a part by that name.",
      });
    }

    const blank = emptyModel(model.mirror, model.levels);
    const inside: Bench = { ...open, inside: part };

    return yield* land(
      blank,
      yield* commitChange(inside, blank, { did, model }),
      { did },
      picture
    );
  }, turnstile.withPermits(1));

  return {
    engine,
    files,
    ledger,
    pictures: Ref.get(pictures),
    setPictures: (loaded: Pictures) => Ref.set(pictures, loaded),
    current: () => newest().pipe(Effect.map(entered)),
    whole: newest,
    addPart,
    toPicture,
    sceneOf,
    change,
    adjust,
    reading,
    keptPicture,
    rewind,
    pick,
    pickAs,
    edit,
    look,
    start,
  };
});

export class Workbench extends Context.Service<
  Workbench,
  Effect.Success<typeof makeWorkbench>
>()("@rat-stack/box-modeling/workbench") {
  static readonly layer = Layer.effect(Workbench, makeWorkbench);
}
