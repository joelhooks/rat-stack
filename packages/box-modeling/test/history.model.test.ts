import { expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Match, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import {
  addPrimitive,
  cutLoops,
  extrudeParts,
  insetFaces,
  setMirror,
  moveParts,
  openModel,
  placePoints,
  removeParts,
  tidy,
  slideEdges,
  undoMoves,
} from "../src/moves.js";
import { apply, emptyForm } from "../src/patch.js";
import type { Form } from "../src/patch.js";
import { name } from "../src/seams.js";
import { Pick } from "../src/select.js";
import { Primitive } from "../src/shapes.js";
import { item } from "../src/vector.js";
import { Workbench } from "../src/workbench.js";
import { makeBench } from "./bench.js";

const Small = Schema.Int.check(Schema.isBetween({ minimum: -9, maximum: 9 }));

const Spot = Schema.Struct({ x: Small, y: Small, z: Small });

const Step = Schema.TaggedUnion({
  Move: { at: Spot, by: Spot, radius: Schema.Literals([0, 4, 9]) },
  Place: { at: Spot, to: Spot },
  Extrude: { at: Spot, by: Spot },
  ExtrudePath: { at: Spot, first: Spot, second: Spot },
  Cut: { at: Spot },
  Slide: { at: Spot, towards: Spot },
  Relax: { at: Spot },
  Delete: { at: Spot },
  Inset: { at: Spot },
  Mirror: { on: Schema.Boolean },
  Lock: { at: Spot, lock: Schema.Boolean },
});

const steps = Arbitrary.array(Arbitrary.schema(Step), {
  minLength: 1,
  maxLength: 14,
});

const quiet = { picture: false } as const;

const face = (at: typeof Spot.Type) =>
  [Pick.cases.Near.make({ kind: "faces", at })] as const;

const point = (at: typeof Spot.Type) =>
  Pick.cases.Near.make({ kind: "vertices", at });

const run = Match.type<typeof Step.Type>().pipe(
  Match.tagsExhaustive({
    Move: ({ at, by, radius }) =>
      moveParts(
        radius === 0
          ? { on: [point(at)], by, ...quiet }
          : { on: [point(at)], by, soft: { radius }, ...quiet }
      ),
    Place: ({ at, to }) =>
      placePoints({ points: [{ pick: point(at), to }], ...quiet }),
    Extrude: ({ at, by }) => extrudeParts({ on: face(at), by, ...quiet }),
    ExtrudePath: ({ at, first, second }) =>
      extrudeParts({
        on: face(at),
        path: [{ to: first, size: 0.8 }, { to: second }],
        ...quiet,
      }),
    Cut: ({ at }) => cutLoops({ at, ...quiet }),
    Slide: ({ at, towards }) =>
      slideEdges({
        on: [Pick.cases.Loop.make({ at })],
        towards,
        share: 0.3,
        ...quiet,
      }),
    Relax: ({ at }) =>
      tidy({
        on: [{ ...point(at), within: 7 }],
        how: "relax",
        ...quiet,
      }),
    Delete: ({ at }) => removeParts({ on: face(at), how: "delete", ...quiet }),
    Inset: ({ at }) => insetFaces({ on: face(at), width: 1, ...quiet }),
    Mirror: ({ on }) => setMirror({ mirror: on, ...quiet }),
    Lock: ({ at, lock }) =>
      name({
        name: "held",
        on: [{ ...point(at), within: 5 }],
        lock,
        ...quiet,
      }),
  })
);

const attempt = (step: typeof Step.Type) =>
  Effect.exit(run(step)).pipe(
    Effect.tap((exit) =>
      Effect.sync(() => {
        expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(false);
      })
    )
  );

const plain = ({ cage, points, faces, names, mirror: twin, levels }: Form) =>
  JSON.stringify({
    cage,
    points,
    faces,
    names: [...names],
    twin,
    levels,
  });

const start = Effect.gen(function* start() {
  yield* openModel({});
  yield* addPrimitive({
    form: Primitive.cases.Box.make({
      size: { x: 12, y: 12, z: 12 },
      segments: { x: 2, y: 2, z: 2 },
    }),
    ...quiet,
  });
});

const current = Effect.gen(function* current() {
  const bench = yield* Workbench;

  return yield* bench.current();
});

const onlyOneAt = ({ cage, points }: Form) => {
  const found = new Map<string, string | undefined>();

  for (const [vertex, position] of cage.positions.entries()) {
    const spot = position.join(":");

    found.set(spot, found.has(spot) ? undefined : points[vertex]);
  }

  return found;
};

it.effect.prop(
  "taking back any run of moves gives exactly the model from before them",
  [steps, Arbitrary.schema(Schema.Literals([1, 2, 5]))],
  ([history, together]) =>
    Effect.gen(function* undoRun() {
      yield* start;
      const seen = [plain((yield* current).model)];

      for (const step of history) {
        const before = (yield* current).revision;

        yield* attempt(step);

        const now = yield* current;

        if (now.revision === before) {
          expect(plain(now.model)).toBe(seen.at(-1));
        } else {
          seen.push(plain(now.model));
        }
      }

      const taken = seen.length - 1;
      const several = Math.min(together, taken);

      if (several > 0) {
        yield* undoMoves({ steps: several, ...quiet });
      }

      for (let left = taken - several; left >= 0; left -= 1) {
        expect(plain((yield* current).model)).toBe(seen[left]);

        if (left > 0) {
          yield* undoMoves(quiet);
        }
      }
    }).pipe(Effect.provide(makeBench().layer)),
  { arbitrary: { runs: 80, size: 14 } }
);

it.effect.prop(
  "replaying the recorded changes builds the same model, and every name belongs to one part",
  [steps],
  ([history]) =>
    Effect.gen(function* replay() {
      yield* start;
      // oxlint-disable-next-line unicorn/no-array-method-this-argument -- Effect.forEach is the Effect combinator, not Array#forEach with a thisArg.
      yield* Effect.forEach(history, (step) => attempt(step));

      const { log, model } = yield* current;

      let replayed = emptyForm(true, 2);

      for (const { patch } of log) {
        const landed = apply(replayed, patch);

        expect(landed.clashes).toEqual([]);
        replayed = landed.form;
      }

      expect(plain(replayed)).toBe(plain(model));
      expect(new Set(model.points).size).toBe(model.cage.positions.length);
      expect(new Set(model.faces).size).toBe(model.cage.faces.length);
    }).pipe(Effect.provide(makeBench().layer)),
  { arbitrary: { runs: 80, size: 14 } }
);

it.effect.prop(
  "a point that stays where it was keeps its name, and a locked one can't move",
  [steps],
  ([history]) =>
    Effect.gen(function* keepNames() {
      yield* start;

      for (const step of history) {
        const { model: before } = yield* current;

        yield* attempt(step);

        const { model: after } = yield* current;
        const slides = Step.isAnyOf(["Relax", "Slide"])(step);

        if (slides) {
          expect(after.points).toEqual(before.points);
        }

        const was = onlyOneAt(before);
        const now = onlyOneAt(after);

        for (const [spot, id] of was) {
          const later = now.get(spot);

          const moved =
            (slides || Step.guards.Move(step)) &&
            id !== undefined &&
            after.points.includes(id);

          if (id !== undefined && later !== undefined && !moved) {
            expect(later).toBe(id);
          }
        }

        const held = before.names.get("held");

        if (held?.locked === true && !Step.guards.Lock(step)) {
          for (const vertex of held.vertices) {
            const later = after.points.indexOf(item(before.points, vertex));

            if (!Step.guards.Mirror(step)) {
              expect(after.cage.positions[later]).toEqual(
                before.cage.positions[vertex]
              );
            }
          }
        }
      }
    }).pipe(Effect.provide(makeBench().layer)),
  { arbitrary: { runs: 80, size: 14 } }
);

it.effect("a face pulled through two places keeps both new ends", () =>
  Effect.gen(function* twoEnds() {
    yield* start;
    const before = (yield* current).model.cage;

    yield* extrudeParts({
      on: face({ x: 6, y: 3, z: 3 }),
      path: [{ to: { x: 10 } }, { to: { x: 15 }, size: 0.5 }],
      ...quiet,
    });

    const after = (yield* current).model.cage;

    expect(after.positions.length - before.positions.length).toBe(8);
    expect(after.faces.length - before.faces.length).toBe(8);
    expect(Math.max(...after.positions.map(([x]) => x))).toBeCloseTo(15);
  }).pipe(Effect.provide(makeBench().layer))
);
