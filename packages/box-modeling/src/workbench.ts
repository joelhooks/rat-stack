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

import { countsOf, emptyCage, topologyOf } from "./cage.js";
import type { Edge, Topology } from "./cage.js";
import type { Canvas } from "./canvas.js";
import type { MoveReply, Picture } from "./contracts.js";
import type { EngineMove } from "./engine.js";
import { ModelEngine } from "./engine.js";
import {
  CannotDo,
  NoModel,
  NothingToUndo,
  SeamHeld,
  WrongSelection,
} from "./failures.js";
import type { BoxFailure } from "./failures.js";
import { AUTOSAVE, BenchFiles } from "./files.js";
import { drawLook, gapsOf, noTint } from "./look.js";
import type { Landmark, LookOptions, Mark, Scene } from "./look.js";
import { absorb, emptyModel } from "./model.js";
import type { Model } from "./model.js";
import type { OutlineGap, Trust } from "./outline.js";
import { toPart } from "./part.js";
import { apply, diff, invert, number } from "./patch.js";
import type { Patch, Form } from "./patch.js";
import type { Plate } from "./plate.js";
import { convert, nothing, resolvePicks, summarise } from "./select.js";
import type { Kind, Pick, Point, Selected } from "./select.js";
import { item, round } from "./vector.js";
import type { PlateView, View } from "./view.js";

export interface Commit {
  readonly revision: number;
  readonly did: string;
  readonly patch: typeof Patch.Type;
  readonly selectedBefore: Selected;
}

export interface Bench {
  readonly revision: number;
  readonly model: Model;
  readonly past: readonly Commit[];
  readonly checkpoints: ReadonlyMap<string, Model>;
  readonly look: typeof LookOptions.Type;
}

export interface Pictures {
  readonly plates: ReadonlyMap<typeof PlateView.Type, Plate>;
  readonly landmarks: readonly (typeof Landmark.Type)[];
  readonly marks: readonly Mark[];
  readonly trust: readonly (typeof Trust.Type)[];
}

const HISTORY = 400;

const SMALL_PANEL = 320;

const GAP_CELLS = 300;

export interface Change {
  readonly did: string;
  readonly model: Model;
  readonly furthest?: number;
  readonly notes?: readonly string[];
}

const folded = (point: typeof Point.Type, mirror: boolean): typeof Point.Type =>
  mirror && point.x !== undefined && point.x < 0
    ? { ...point, x: -point.x }
    : point;

export const foldPick = (
  pick: typeof Pick.Type,
  mirror: boolean
): typeof Pick.Type =>
  "at" in pick ? { ...pick, at: folded(pick.at, mirror) } : pick;

export const pairsOf = (topology: Topology, edges: readonly number[]) =>
  edges.map((edge): Edge => item(topology.edges, edge));

export const commitChange = (open: Bench, change: Change): Bench => {
  const revision = open.revision + 1;
  const patch = number(diff(open.model, change.model), revision);
  const { form } = apply(open.model, patch);

  return {
    ...open,
    revision,
    model: { ...form, selected: change.model.selected },
    past: [
      ...open.past,
      { revision, did: change.did, patch, selectedBefore: open.model.selected },
    ].slice(-HISTORY),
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

    if (next.model.cage.faces.length > 0) {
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
    wantsPicture: boolean
  ): Effect.fn.Return<typeof MoveReply.Type, typeof BoxFailure.Type> {
    const { model, revision } = after;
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

    const measured =
      change.furthest === undefined
        ? facts
        : { ...facts, furthestMm: round(change.furthest) };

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
    picture?: boolean
  ) {
    const answer = yield* reply(before, next, change, picture ?? true);

    yield* keep(next);

    return answer;
  });

  const change = Effect.fn("Workbench.change")(function* change(
    picture: boolean | undefined,
    run: (
      model: Model,
      topology: Topology,
      open: Bench
    ) => Effect.Effect<Change, typeof BoxFailure.Type>
  ) {
    const open = yield* current();
    const made = yield* run(open.model, topologyOf(open.model.cage), open);

    return yield* land(open.model, commitChange(open, made), made, picture);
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
    const open = yield* current();
    const made = yield* run(open, topologyOf(open.model.cage));

    return yield* land(open.model, made.bench, made.change, picture);
  }, turnstile.withPermits(1));

  const rewind = Effect.fn("Workbench.rewind")(function* rewind(
    steps: number,
    picture: boolean | undefined
  ) {
    const open = yield* current();
    const oldest = open.past.at(-steps);

    if (oldest === undefined) {
      return yield* new NothingToUndo({
        steps,
        available: open.past.length,
      });
    }

    let form: Form = open.model;

    for (const { patch } of open.past.slice(-steps).toReversed()) {
      ({ form } = apply(form, invert(patch)));
    }

    const next: Bench = {
      ...open,
      revision: open.revision + 1,
      model: { ...form, selected: oldest.selectedBefore },
      past: open.past.slice(0, -steps),
    };

    const did = `Took back ${steps} ${steps === 1 ? "move" : "moves"}`;

    return yield* land(open.model, next, { did }, picture);
  }, turnstile.withPermits(1));

  const pick = Effect.fnUntraced(function* pick(
    open: Bench,
    topology: Topology,
    on: readonly (typeof Pick.Type)[] | undefined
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
    on: readonly (typeof Pick.Type)[] | undefined,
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
    const open = yield* current();
    const scene = yield* sceneOf(open.model);
    const gaps = gapsOf(scene, GAP_CELLS);
    const picture = yield* toPicture(drawLook(scene, options, gaps), "look");

    yield* Ref.set(bench, Option.some({ ...open, look: options }));

    return { revision: open.revision, gaps, picture };
  }, turnstile.withPermits(1));

  const start = Effect.fn("Workbench.start")(function* start(
    model: Model,
    did: string
  ) {
    const before = yield* Ref.get(bench);
    const blank = emptyModel(model.mirror, model.levels);

    const open = Option.getOrElse(before, (): Bench => ({
      revision: 0,
      model: blank,
      past: [],
      checkpoints: new Map(),
      look: {},
    }));

    return yield* land(blank, commitChange(open, { did, model }), { did });
  }, turnstile.withPermits(1));

  return {
    engine,
    files,
    pictures: Ref.get(pictures),
    setPictures: (loaded: Pictures) => Ref.set(pictures, loaded),
    current,
    toPicture,
    sceneOf,
    change,
    adjust,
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
