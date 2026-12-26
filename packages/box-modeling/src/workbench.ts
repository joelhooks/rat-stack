import {
  Clock,
  Context,
  Effect,
  Layer,
  Match,
  Option,
  Ref,
  Result,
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
  MorphApproved,
  MoveIsIn,
  NoModel,
  NothingToUndo,
  PointsLocked,
  RegionClaimed,
  SeamHeld,
  SeamNeedsBoth,
  StaleRevision,
  VersionNeeded,
  WrongSelection,
} from "./failures.js";
import type { BoxFailure } from "./failures.js";
import { AUTOSAVE, BenchFiles } from "./files.js";
import { Ledger } from "./ledger.js";
import type { CommitRefusal, Draft, LandedMove, News } from "./ledger.js";
import { defaultViews, drawLook, gapsOf, noTint } from "./look.js";
import type { Landmark, LookOptions, Mark, Scene } from "./look.js";
import { absorb, emptyModel } from "./model.js";
import type { Model } from "./model.js";
import {
  bothSides,
  jointsChangedIn,
  marksOf,
  marksOn,
  morphChange,
  morphed,
  morphName,
  movingIn,
  ownSide,
  settledOffsets,
  withZeros,
} from "./morph.js";
import type { Mark as Marked, Mix } from "./morph.js";
import type { OutlineGap, Trust } from "./outline.js";
import { toPart } from "./part.js";
import { applyAll, invert } from "./patch.js";
import type { Form } from "./patch.js";
import {
  assembled,
  dressed,
  hasLayers,
  joined,
  pieceChange,
  pieceOf,
  posed,
  pullsOf,
} from "./piece.js";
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
import {
  faultInPose,
  faultInSkeleton,
  faultInWeights,
  movesOf,
  settledWeights,
  weightsName,
} from "./skin.js";
import type { Pose, Pulls, Skeleton, Weights } from "./skin.js";
import { StoreBroken } from "./store-failures.js";
import { boundsOf, distance, fine, item, mean, roundVec } from "./vector.js";
import type { Vec3 } from "./vector.js";
import type { PlateView, View } from "./view.js";

export interface Looked {
  readonly revision: number;
  readonly parts: readonly (string | null)[];
  readonly morph: string | null;
  readonly views: readonly (typeof View.Type)[];
}

const LOOKS_KEPT = 200;

const lastTouched = (open: Bench, part: string | null, name: string) => {
  const mine = new Set(pieceOf(open.model, part).points);

  return (
    open.log.findLast(
      ({ patch }) =>
        patch.points.some(({ id }) => mine.has(id)) ||
        patch.faces.some((face) => (face.part ?? null) === part) ||
        (patch.morphs ?? []).some((morph) => morph.name === name)
    )?.revision ?? 0
  );
};

const unseen = (
  open: Bench,
  part: string | null,
  morph: string,
  wanted: readonly (typeof View.Type)[]
) => {
  const since = lastTouched(open, part, morphName(part, morph));

  return ([null, morph] as const).flatMap((what) => {
    const views = open.looks.flatMap((look) =>
      look.morph === what && look.revision >= since && look.parts.includes(part)
        ? [...look.views]
        : []
    );

    let next = 0;

    for (const view of views) {
      next += view === wanted[next] ? 1 : 0;
    }

    const missing = wanted.slice(next);

    return missing.length === 0
      ? []
      : [`${what ?? "the rest pose"} from ${missing.join(", then ")}`];
  });
};

const remembering = (
  open: Bench,
  options: typeof LookOptions.Type,
  around: boolean,
  mixed: Mix
): Bench => {
  const { mix: _, pose, ...look } = options;

  const parts = around
    ? (options.parts ?? [null, ...open.model.parts.keys()])
    : [open.inside];

  const shares = Object.entries(mixed).filter(([, share]) => share !== 0);

  const names = new Set(
    parts.flatMap((part) => shares.map(([morph]) => morphName(part, morph)))
  );

  const [first] = shares;
  const alone = shares.length < 2 && (first?.[1] ?? 1) === 1;

  const looked: Looked = {
    revision: open.revision,
    parts,
    morph: first?.[0] ?? null,
    views: options.views ?? defaultViews,
  };

  return {
    ...open,
    look,
    seen: new Map([
      ...open.seen,
      ...[...open.model.morphs.keys()].flatMap((name) =>
        names.has(name) ? [[name, open.revision] as const] : []
      ),
      ...(pose === undefined
        ? []
        : parts.map((part) => [weightsName(part), open.revision] as const)),
    ]),
    looks:
      alone && pose === undefined && options.influence === undefined
        ? [...open.looks, looked].slice(-LOOKS_KEPT)
        : open.looks,
  };
};

export interface Bench {
  readonly position: number;
  readonly revision: number;
  readonly inside: string | null;
  readonly morph: string | null;
  readonly morphChoice: NamedSelection;
  readonly seen: ReadonlyMap<string, number>;
  readonly looks: readonly Looked[];
  readonly model: Model;
  readonly log: readonly LandedMove[];
  readonly mine: readonly LandedMove[];
  readonly choices: ReadonlyMap<number, NamedSelection>;
  readonly checkpoints: ReadonlyMap<string, Form>;
  readonly keptOn: ReadonlyMap<string, number>;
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
  readonly alone?: boolean;
  readonly replaces?: number;
  readonly goesBack?: boolean;
  readonly skin?: ReadonlyMap<string, typeof Pulls.Type>;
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

const movesFor = Effect.fn("Workbench.movesFor")(function* movesFor(
  { skeleton, weights }: Model,
  pose: typeof Pose.Type,
  influence: string | undefined,
  inside: string | null,
  wanted: readonly string[]
) {
  const fault = faultInPose(pose);

  if (fault !== null) {
    return yield* new CannotDo({ move: "Looking", why: fault });
  }

  if (skeleton === null) {
    return yield* new CannotDo({
      move: "Looking",
      why: "this model has no skeleton yet.",
    });
  }

  const unjointed = [
    ...Object.keys(pose),
    ...(influence === undefined ? [] : [influence]),
  ].find((joint) => skeleton.every(({ name }) => name !== joint));

  if (unjointed !== undefined) {
    return yield* new CannotDo({
      move: "Looking",
      why: `the skeleton has no joint ${unjointed}.`,
    });
  }

  if (!weights.has(inside) && wanted.every((part) => !weights.has(part))) {
    return yield* new CannotDo({
      move: "Looking",
      why: "nothing here has weights yet, so no joint moves it.",
    });
  }

  return movesOf(skeleton, pose);
});

const HEAT = 100;

const PLAIN =
  "A plain blend of the joints, for checking weights. It isn't the final deformation.";

const isStill = (patch: LandedMove["patch"]) =>
  patch.points.length === 0 &&
  patch.faces.length === 0 &&
  patch.names.length === 0 &&
  patch.parts === undefined &&
  patch.morphs === undefined &&
  patch.skeleton === undefined &&
  patch.weights === undefined &&
  patch.settings === undefined;

interface CaughtUp {
  readonly next: Bench;
  readonly clashes: readonly string[];
}

const caughtUp = (
  open: Bench,
  { moves, position }: News,
  me: string
): CaughtUp => {
  if (moves.length === 0) {
    return { next: { ...open, position }, clashes: [] };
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
    position,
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

  if (open.morph !== null) {
    const shown = morphed(model, inside, pieceOf(model, inside), {
      [open.morph]: 1,
    });

    return {
      ...open,
      model: { ...shown, selected: findNamed(shown, open.morphChoice) },
    };
  }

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

const tooNew = (move: string, revision: number) =>
  new CannotDo({ move, why: `the model is only at version ${revision}.` });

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

    return next.model.cage.faces.length === 0 || ledger.shared
      ? true
      : yield* files.writeModel(AUTOSAVE, toPart(next.model), true).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false)
        );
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

    const scene: Scene = { ...loaded, model, surface, tint: noTint, heat: [] };

    return scene;
  });

  const heatedBy = Effect.fnUntraced(function* heatedBy(
    joint: string,
    whole: Model,
    { model, sources }: ReturnType<typeof joined>
  ) {
    const scene = yield* sceneOf(model);
    const pulls = pullsOf(whole, sources, joint);

    const spread = yield* engine.surface(
      {
        faces: model.cage.faces,
        positions: model.cage.positions.map(([, y, z], vertex): Vec3 => [
          item(pulls, vertex) * HEAT,
          y,
          z,
        ]),
      },
      { mirror: false, levels: model.levels }
    );

    if (spread.positions.length !== scene.surface.positions.length) {
      return yield* new CannotDo({
        move: "Looking",
        why: "the engine smoothed the colours differently from the surface.",
      });
    }

    const followers = pulls.filter((share) => share > 0);

    return {
      scene: { ...scene, heat: spread.positions.map(([x]) => x / HEAT) },
      note: `Coloured by how strongly ${joint} pulls. ${followers.length} points follow it, the strongest by ${fine(Math.max(0, ...followers))}.`,
    };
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

    const drawn = wanted
      ? yield* Effect.gen(function* draw() {
          const scene = yield* sceneOf(model);
          const gaps = gapsOf(scene, GAP_CELLS);

          return {
            gaps,
            picture: yield* toPicture(
              drawLook(scene, smallLook(scene, after.look), gaps),
              "move"
            ),
          };
        }).pipe(Effect.option)
      : Option.none();

    const scene = Option.getOrUndefined(drawn);
    const gaps = scene?.gaps ?? [];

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
        ...(wanted && scene === undefined
          ? [
              "This is done, but its picture couldn't be drawn. Don't repeat it. box_look tries again.",
            ]
          : []),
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

    return scene === undefined
      ? measured
      : { ...measured, picture: scene.picture };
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

    const kept = yield* keep(
      answer.picture === undefined || next.morph === null
        ? next
        : {
            ...next,
            seen: new Map(next.seen).set(
              morphName(next.inside, next.morph),
              next.revision
            ),
          }
    );

    return kept
      ? answer
      : {
          ...answer,
          notes: [
            ...answer.notes,
            "The move is in, but the autosave file couldn't be written. Save the model yourself.",
          ],
        };
  });

  const catchUp = Effect.fnUntraced(function* catchUp(open: Bench) {
    const news = yield* ledger.since(open.position);
    const { next, clashes } = caughtUp(open, news, ledger.agent);

    if (clashes.length > 0) {
      return yield* new StoreBroken({
        cause: `The history doesn't fit the model at ${clashes.slice(0, 5).join(", ")}.`,
      });
    }

    yield* Ref.set(bench, Option.some(next));

    return next;
  });

  const afterLanding = (open: Bench, revision: number) =>
    catchUp(open).pipe(
      Effect.mapError(({ message }) => new MoveIsIn({ revision, why: message }))
    );

  const peek = Effect.fnUntraced(function* peek() {
    const open = yield* current();
    const news = yield* ledger.since(open.position);
    const { next, clashes } = caughtUp(open, news, ledger.agent);

    if (clashes.length > 0) {
      return yield* new StoreBroken({
        cause: `The history doesn't fit the model at ${clashes.slice(0, 5).join(", ")}.`,
      });
    }

    yield* Ref.update(bench, (now) =>
      Option.isSome(now) && now.value === open ? Option.some(next) : now
    );

    return next;
  });

  const newest = Effect.fnUntraced(function* newest() {
    return yield* catchUp(yield* current());
  });

  const newestHere = Effect.fnUntraced(function* newestHere() {
    const open = yield* newest();
    const { inside, model } = open;

    return inside === null || model.parts.has(inside)
      ? open
      : yield* new CannotDo({
          move: "Working here",
          why: `the part you were in, ${inside}, has been taken out of the model. Go into another with box_open and part: ${[...model.parts.keys()].join(", ") || "there are none"}.`,
        });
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
    refusal: CommitRefusal,
    backTo: number | null
  ) {
    const picture = yield* freshPicture(open).pipe(
      Effect.orElseSucceed(() => null)
    );

    const yoursSince =
      backTo === null
        ? null
        : yield* ledger.facts.pipe(
            Effect.map(
              ({ agents }) =>
                (agents[ledger.agent]?.moves ?? []).filter(
                  (move) => move.revision > backTo
                ).length
            ),
            Effect.orElseSucceed(() => null)
          );

    return yield* Match.valueTags(refusal, {
      StaleRevision: ({ by, did, revision, parts }) =>
        Effect.fail(
          new StaleRevision({ by, did, revision, parts, yoursSince, picture })
        ),
      RegionClaimed: ({ by, region, until }) =>
        Effect.fail(new RegionClaimed({ by, region, until, picture })),
      SeamNeedsBoth: ({ seam, waitingFor }) =>
        Effect.fail(new SeamNeedsBoth({ seam, waitingFor, picture })),
      VersionNeeded: ({ what, by, revision }) =>
        Effect.fail(new VersionNeeded({ what, by, revision, picture })),
      PointsLocked: ({ lock, by }) =>
        Effect.fail(new PointsLocked({ lock, by, picture })),
      BuiltOn: ({ by, did, revision }) =>
        Effect.fail(new BuiltOn({ by, did, revision, picture })),
      MorphApproved: ({ morph, by }) =>
        Effect.fail(new MorphApproved({ morph, by })),
      Unknown: ({ what }) =>
        Effect.fail(
          new CannotDo({ move: "The move", why: `there is no ${what}.` })
        ),
    });
  });

  const commit = Effect.fnUntraced(function* commit(
    open: Bench,
    draft: Pick<
      Draft,
      "did" | "patch" | "undoes" | "place" | "replaces" | "blind"
    >,
    looked: readonly number[],
    backTo: number | null
  ) {
    return yield* ledger
      .commit({
        ...draft,
        base: open.revision,
        reads:
          draft.undoes === null
            ? readsOf(open.model, open.inside, draft.patch, looked)
            : { points: [], faces: [], names: [] },
      })
      .pipe(
        Effect.catchTag(
          [
            "StaleRevision",
            "RegionClaimed",
            "SeamNeedsBoth",
            "BuiltOn",
            "PointsLocked",
            "VersionNeeded",
            "MorphApproved",
            "Unknown",
          ],
          (refusal: CommitRefusal) => refused(open, refusal, backTo)
        )
      );
  });

  const commitChange = Effect.fnUntraced(function* commitChange(
    open: Bench,
    before: Model,
    {
      did,
      model,
      movesLocked = false,
      alone = false,
      replaces,
      goesBack = false,
      skin,
    }: Change
  ) {
    const shifted = movesLocked ? undefined : shiftedLock(before, model);

    if (shifted !== undefined) {
      return yield* new SeamHeld({
        ring: shifted.name,
        points: shifted.count,
      });
    }

    if (!before.mirror && model.mirror && hasLayers(open.model, open.inside)) {
      return yield* new CannotDo({
        move: did,
        why: "this part has morphs or weights, and the mirror would throw away what they do on the -X side.",
      });
    }

    const patch =
      open.morph === null
        ? dressed(
            pieceChange(open.model, open.inside, before, model, alone),
            open.inside,
            model.mirror,
            skin
          )
        : morphChange(
            open.model,
            open.inside,
            pieceOf(open.model, open.inside),
            open.morph,
            before,
            model
          );

    if (patch === undefined) {
      return yield* new CannotDo({
        move: did,
        why: `${open.morph ?? "a morph"} only moves points. Go back to the part with box_open to change its faces.`,
      });
    }

    const chosen = namesOf(model, model.selected);

    if (isStill(patch)) {
      return {
        ...open,
        morphChoice: chosen,
        model: { ...open.model, selected: findNamed(open.model, chosen) },
      };
    }

    const revision = yield* commit(
      open,
      {
        did,
        patch,
        undoes: null,
        place: middleOfAll(model),
        ...(replaces === undefined ? undefined : { replaces }),
      },
      [],
      goesBack ? (replaces ?? null) : null
    );

    const next = yield* afterLanding(open, revision);

    if (open.morph !== null) {
      return { ...next, morphChoice: chosen };
    }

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

  const strandedBy = Effect.fnUntraced(function* strandedBy(
    open: Bench,
    next: Bench
  ) {
    const touched = [...next.model.morphs].filter(
      ([name]) =>
        name.startsWith(morphName(open.inside, "")) &&
        (open.inside !== null || !name.includes("/"))
    );

    if (open.morph !== null || touched.length === 0) {
      return [];
    }

    const facts = yield* ledger.facts;
    const piece = pieceOf(next.model, open.inside);

    const stranded = touched.flatMap(([name, offsets]) => {
      const count = marksOf(
        piece,
        offsets,
        next.log,
        facts.morphs[name]?.checked ?? 0
      ).filter(({ revision }) => revision === next.revision).length;

      return count === 0
        ? []
        : [
            `${name} (${count} points, ${facts.morphs[name]?.by ?? "nobody"}'s)`,
          ];
    });

    return stranded.length === 0
      ? []
      : [
          `This changed the shape under ${stranded.length} ${stranded.length === 1 ? "morph" : "morphs"}, which now need a look: ${stranded.join(", ")}`,
        ];
  });

  const change = Effect.fn("Workbench.change")(function* change(
    picture: boolean | undefined,
    run: (
      model: Model,
      topology: Topology,
      open: Bench
    ) => Effect.Effect<Change, typeof BoxFailure.Type>
  ) {
    const open = yield* newestHere();
    const inner = entered(open);

    if (inner.model.cage.faces.length === 0 && open.model.parts.size > 0) {
      return yield* new CannotDo({
        move: "A change here",
        why: `this model is made of parts, and you aren't inside one. Open one with box_open and part: ${[...open.model.parts.keys()].join(", ")}.`,
      });
    }

    const made = yield* run(inner.model, topologyOf(inner.model.cage), inner);

    const next = yield* commitChange(open, inner.model, made);

    const stranded = yield* strandedBy(open, next).pipe(
      Effect.orElseSucceed(() => [
        "Couldn't check which morphs this touched. box_morphs lists them.",
      ])
    );

    return yield* land(
      inner.model,
      next,
      { ...made, notes: [...(made.notes ?? []), ...stranded] },
      picture,
      open.revision
    );
  }, turnstile.withPermits(1));

  const putMorph = Effect.fn("Workbench.putMorph")(function* putMorph(
    morph: string,
    given: ReadonlyMap<string, Vec3>,
    madeOn: number | undefined,
    replaces: number | undefined,
    picture: boolean | undefined
  ) {
    const open = yield* newestHere();
    const { model, inside } = open;
    const { points: all } = bothSides(pieceOf(model, inside));
    const known = new Set(all);
    const stranger = [...given.keys()].find((id) => !known.has(id));
    const offsets = withZeros(all, given, madeOn ?? open.revision);

    if (stranger !== undefined || given.size === 0) {
      return yield* new CannotDo({
        move: `Putting in ${morph}`,
        why:
          stranger === undefined
            ? "it has no offsets."
            : `${inside ?? "this model"} has no point ${stranger}.`,
      });
    }

    if (Math.max(madeOn ?? 0, replaces ?? 0) > open.revision) {
      return yield* tooNew(`Putting in ${morph}`, open.revision);
    }

    const name = morphName(inside, morph);
    const stored = model.morphs.get(name) ?? new Map<string, Vec3>();

    const points = [...new Set([...stored.keys(), ...offsets.keys()])].map(
      (id) => ({
        id,
        was: stored.get(id) ?? null,
        now: offsets.get(id) ?? null,
      })
    );

    const did = `Put in ${morph}: ${given.size} points`;
    const before = entered({ ...open, morph }).model;

    const entry =
      madeOn === undefined ? { name, points } : { name, points, madeOn };

    const revision = yield* commit(
      open,
      {
        did,
        patch: { points: [], faces: [], names: [], morphs: [entry] },
        undoes: null,
        place: null,
        ...(replaces === undefined ? { blind: true } : { replaces }),
      },
      [],
      null
    );

    const next = yield* afterLanding(open, revision);

    const answer = yield* land(
      before,
      { ...next, morph },
      { did },
      picture,
      open.revision
    );

    yield* Ref.update(
      bench,
      Option.map((now) => ({
        ...now,
        morph: open.morph,
        morphChoice: open.morphChoice,
      }))
    );

    return answer;
  }, turnstile.withPermits(1));

  const putSkeleton = Effect.fn("Workbench.putSkeleton")(function* putSkeleton(
    skeleton: typeof Skeleton.Type,
    replaces: number | undefined
  ) {
    const open = yield* newest();

    if (replaces !== undefined && replaces > open.revision) {
      return yield* tooNew("Putting in the skeleton", open.revision);
    }

    const fault = faultInSkeleton(skeleton);
    const names = new Set(skeleton.map(({ name }) => name));

    const orphan = [...open.model.weights]
      .flatMap(([part, held]) =>
        bothSides(pieceOf(open.model, part)).points.flatMap(
          (id) => held.get(id) ?? []
        )
      )
      .find(([joint]) => !names.has(joint));

    if (fault !== null || orphan !== undefined) {
      return yield* new CannotDo({
        move: "Putting in the skeleton",
        why:
          fault ??
          `points still follow ${orphan?.[0] ?? ""}, which it no longer has. Change their weights first.`,
      });
    }

    const did = `Put in a skeleton of ${skeleton.length} joints`;

    const revision = yield* commit(
      open,
      {
        did,
        patch: {
          points: [],
          faces: [],
          names: [],
          skeleton: { was: open.model.skeleton, now: skeleton },
        },
        undoes: null,
        place: null,
        ...(replaces === undefined ? { blind: true } : { replaces }),
      },
      [],
      null
    );

    yield* afterLanding(open, revision);

    return { did };
  }, turnstile.withPermits(1));

  const putWeights = Effect.fn("Workbench.putWeights")(function* putWeights(
    given: Weights,
    madeOn: number | undefined,
    replaces: number | undefined,
    keepOthers: boolean
  ) {
    const open = yield* newestHere();
    const { model, inside } = open;
    const points = new Set(bothSides(pieceOf(model, inside)).points);
    const joints = new Set((model.skeleton ?? []).map(({ name }) => name));

    const fault =
      Math.max(madeOn ?? 0, replaces ?? 0) > open.revision
        ? `the model is only at version ${open.revision}.`
        : faultInWeights(given, points, joints);

    if (fault !== null || given.size === 0) {
      return yield* new CannotDo({
        move: "Putting in weights",
        why: fault ?? "there are none.",
      });
    }

    const stored = model.weights.get(inside) ?? new Map<string, never>();

    const ids = new Set([
      ...given.keys(),
      ...(keepOthers ? [] : stored.keys()),
    ]);

    const did = `Put in weights for ${given.size} points`;

    const entry = {
      part: inside,
      points: [...ids].map((id) => ({
        id,
        was: stored.get(id) ?? null,
        now: given.get(id) ?? null,
      })),
    };

    const revision = yield* commit(
      open,
      {
        did,
        patch: {
          points: [],
          faces: [],
          names: [],
          weights: [madeOn === undefined ? entry : { ...entry, madeOn }],
        },
        undoes: null,
        place: null,
        ...(replaces === undefined ? { blind: true } : { replaces }),
      },
      [],
      null
    );

    const next = yield* afterLanding(open, revision);
    const both = bothSides(pieceOf(next.model, inside));
    const held = next.model.weights.get(inside) ?? new Map<string, never>();
    const settled = settledWeights(both, held);

    return {
      did,
      unweighted: both.points.length - settled.size,
      blended: both.points.filter((id) => settled.has(id) && !held.has(id))
        .length,
    };
  }, turnstile.withPermits(1));

  const weighted = Effect.fn("Workbench.weighted")(function* weighted() {
    const open = yield* peek();
    const facts = yield* ledger.facts;
    const changedSince = jointsChangedIn(open.log);

    const takenBack = new Set(
      open.log.flatMap(({ revision, undoes }) =>
        undoes === null ? [] : [revision, undoes]
      )
    );

    return [...open.model.weights].map(([part, stored]) => {
      const name = weightsName(part);
      const fact = facts.morphs[name];
      const checked = fact?.checked ?? 0;
      const piece = pieceOf(open.model, part);
      const both = bothSides(piece);
      const settled = settledWeights(both, stored);
      const landedAt = new Map<string, number>();

      for (const { patch, revision } of open.log) {
        const put = patch.weights?.find((one) => one.part === part);

        for (const { id, now } of put?.points ?? []) {
          if (!takenBack.has(revision) && now !== null) {
            landedAt.set(id, put?.madeOn ?? revision);
          }
        }
      }

      const under = marksOn(
        piece,
        new Set([...stored.keys(), ...settled.keys()].map(ownSide)),
        open.log,
        checked
      );

      const already = new Set(under.map(({ id }) => id));

      const jointed = [...settled].flatMap(([id, pulls]): Marked[] => {
        const changes = changedSince(Math.max(checked, landedAt.get(id) ?? 0));

        const move = pulls
          .map(([joint]) => changes.get(joint))
          .find((one) => one !== undefined);

        return move === undefined || already.has(ownSide(id))
          ? []
          : [{ id, why: "joint", mm: 0, by: move.by, revision: move.revision }];
      });

      return {
        name,
        part,
        weights: settled,
        unweighted: both.points.filter((id) => !settled.has(id)).length,
        blended: both.points.filter((id) => settled.has(id) && !stored.has(id))
          .length,
        fact,
        seen: open.seen.get(name),
        points: piece.points,
        marks: [...under, ...jointed],
      };
    });
  });

  const morphs = Effect.fn("Workbench.morphs")(function* morphs() {
    const open = yield* peek();
    const facts = yield* ledger.facts;

    return [...open.model.morphs].map(([name, offsets]) => {
      const cut = name.indexOf("/");
      const part = cut === -1 ? null : name.slice(0, cut);
      const fact = facts.morphs[name];

      return {
        name,
        part,
        morph: name.slice(cut + 1),
        offsets,
        moving: movingIn(
          settledOffsets(bothSides(pieceOf(open.model, part)), offsets)
        ).length,
        fact,
        seen: open.seen.get(name),
        points: pieceOf(open.model, part).points,
        unseen: unseen(open, part, name.slice(cut + 1), ledger.review),
        marks: marksOf(
          pieceOf(open.model, part),
          offsets,
          open.log,
          fact?.checked ?? 0
        ),
      };
    });
  });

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
    const open = yield* newestHere();
    const inner = entered(open);
    const made = yield* run(inner, topologyOf(inner.model.cage));
    const chosen = namesOf(made.bench.model, made.bench.model.selected);

    const next: Bench = {
      ...made.bench,
      morphChoice: chosen,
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

    const taking = open.mine.slice(-steps).toReversed();
    let now = open;
    let taken = 0;
    let stopped: string | undefined;

    for (const { patch, revision, did } of taking) {
      const undone = yield* commit(
        now,
        {
          did: `Took back: ${did}`,
          patch: invert(patch),
          undoes: revision,
          place: null,
        },
        [],
        null
      ).pipe(Effect.result);

      if (Result.isFailure(undone)) {
        if (taken === 0) {
          return yield* undone.failure;
        }

        stopped = undone.failure.message;
        break;
      }

      const next = yield* afterLanding(now, undone.success);
      const chosen = next.choices.get(revision);

      taken += 1;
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

    const did =
      stopped === undefined
        ? `Took back ${steps} ${steps === 1 ? "move" : "moves"}`
        : `Took back ${taken} of ${steps} moves`;

    const notes =
      stopped === undefined ? [] : [`The next one stayed. ${stopped}`];

    return yield* land(
      entered(open).model,
      now,
      { did, notes },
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

  const plainScene = (
    open: Bench,
    { mix, parts }: typeof LookOptions.Type,
    around: boolean
  ) => {
    if (around) {
      return sceneOf(assembled(open.model, mix, parts));
    }

    return sceneOf(
      mix === undefined
        ? entered(open).model
        : morphed(
            open.model,
            open.inside,
            pieceOf(open.model, open.inside),
            mix
          )
    );
  };

  const sceneFor = Effect.fnUntraced(function* sceneFor(
    open: Bench,
    options: typeof LookOptions.Type,
    around: boolean,
    mixed: Mix
  ) {
    const { pose, influence } = options;
    const { model, inside } = open;

    if (pose === undefined && influence === undefined) {
      return { scene: yield* plainScene(open, options, around), notes: [] };
    }

    const here = inside === null ? [] : [inside];
    const wanted = around ? (options.parts ?? [...model.parts.keys()]) : here;
    const bare = wanted.filter((part) => !model.weights.has(part));
    const clad = wanted.filter((part) => !bare.includes(part));

    const moves = yield* movesFor(model, pose ?? {}, influence, inside, wanted);

    const notes = [
      ...(pose === undefined ? [] : [PLAIN]),
      ...(bare.length === 0
        ? []
        : [`Left out, because they have no weights: ${bare.join(", ")}`]),
    ];

    if (influence !== undefined) {
      const { scene, note } = yield* heatedBy(
        influence,
        model,
        joined(model, mixed, wanted.length === 0 ? undefined : clad, moves)
      );

      return { scene, notes: [note, ...notes] };
    }

    const scene = yield* sceneOf(
      around
        ? assembled(model, mixed, wanted.length === 0 ? undefined : clad, moves)
        : posed(
            model,
            inside,
            morphed(model, inside, pieceOf(model, inside), mixed),
            moves
          )
    );

    return { scene, notes };
  });

  const look = Effect.fn("Workbench.look")(function* look(
    options: typeof LookOptions.Type
  ) {
    const open = yield* newest();
    const { parts } = open.model;
    const around = options.around ?? (parts.size > 0 && open.inside === null);

    const { mix } = options;

    const stranger = options.parts?.find((part) => !parts.has(part));

    if (stranger !== undefined) {
      return yield* new CannotDo({
        move: "Looking",
        why: `there is no part ${stranger}. The parts are ${[...parts.keys()].join(", ")}.`,
      });
    }

    const mixed = mix ?? (open.morph === null ? {} : { [open.morph]: 1 });

    const unknown = Object.keys(mixed).find(
      (morph) =>
        morph !== open.morph &&
        ![...open.model.morphs.keys()].some(
          (name) => name.split("/").at(-1) === morph
        )
    );

    if (unknown !== undefined) {
      return yield* new CannotDo({
        move: "Looking",
        why: `there is no morph ${unknown}. box_morphs lists them.`,
      });
    }

    const { scene, notes } = yield* sceneFor(open, options, around, mixed);
    const gaps = gapsOf(scene, GAP_CELLS);
    const picture = yield* toPicture(drawLook(scene, options, gaps), "look");

    yield* Ref.set(
      bench,
      Option.some(remembering(open, options, around, mixed))
    );

    return {
      revision: open.revision,
      gaps,
      notes,
      picture,
    };
  }, turnstile.withPermits(1));

  const start = Effect.fn("Workbench.start")(function* start(
    model: Model,
    did: string,
    joins: boolean,
    part?: string,
    morph?: string
  ) {
    const before = yield* Ref.get(bench);
    const blank = emptyModel(model.mirror, model.levels);

    const open = yield* catchUp(
      Option.getOrElse(before, (): Bench => ({
        position: 0,
        revision: 0,
        inside: null,
        morph: null,
        morphChoice: { kind: "vertices", names: [] },
        seen: new Map(),
        looks: [],
        model: beginning,
        log: [],
        mine: [],
        choices: new Map(),
        checkpoints: new Map(),
        keptOn: new Map(),
        look: {},
      }))
    );

    if (part !== undefined) {
      const inside: Bench = {
        ...open,
        inside: part,
        morph: morph ?? null,
        morphChoice: { kind: "vertices", names: [] },
      };

      const into = morph === undefined ? part : `${morph} on ${part}`;

      return open.model.parts.has(part)
        ? yield* land(blank, inside, {
            did: `Went into ${into}, at revision ${open.revision}`,
          })
        : yield* new CannotDo({
            move: `Going into ${part}`,
            why: `this model's parts are: ${[...open.model.parts.keys()].join(", ") || "none"}.`,
          });
    }

    if (
      ledger.shared &&
      (open.model.cage.faces.length > 0 || (joins && open.revision > 0))
    ) {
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

    const whole: Bench = { ...open, inside: null, morph: null };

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
    picture: boolean | undefined,
    skin?: ReadonlyMap<string, typeof Pulls.Type>
  ) {
    const open = yield* newest();

    if (open.model.parts.has(part)) {
      return yield* new CannotDo({
        move: `Adding ${part}`,
        why: "this model already has a part by that name.",
      });
    }

    const blank = emptyModel(model.mirror, model.levels);
    const inside: Bench = { ...open, inside: part, morph: null };

    const joints = new Set((open.model.skeleton ?? []).map(({ name }) => name));

    const strange = [...(skin?.values() ?? [])]
      .flat()
      .find(([joint]) => !joints.has(joint))?.[0];

    const worn = strange === undefined ? skin : undefined;

    const notes =
      strange === undefined
        ? []
        : [
            `Its weights were left out, because this model has no joint ${strange}.`,
          ];

    return yield* land(
      blank,
      yield* commitChange(inside, blank, {
        did,
        model,
        ...(worn === undefined ? undefined : { skin: worn }),
      }),
      { did, notes },
      picture
    );
  }, turnstile.withPermits(1));

  return {
    engine,
    files,
    ledger,
    pictures: Ref.get(pictures),
    setPictures: (loaded: Pictures) => Ref.set(pictures, loaded),
    current: () => peek().pipe(Effect.map(entered)),
    whole: peek,
    addPart,
    putMorph,
    morphs,
    putSkeleton,
    putWeights,
    weighted,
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
