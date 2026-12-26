import { Effect, Layer, Match } from "effect";
import { constUndefined } from "effect/Function";

import { mirrored } from "./cage.js";
import type { Cage } from "./cage.js";
import { ModelEngine } from "./engine.js";
import type { Edited, EngineMove } from "./engine.js";
import { EngineRefused, EngineUnavailable, NameTaken } from "./failures.js";
import { sameOrigins } from "./model.js";
import { item, lerp } from "./vector.js";

const extrudeFaces = (
  cage: typeof Cage.Type,
  chosen: readonly number[]
): typeof Edited.Type => {
  const inside = new Set(chosen);
  const lifted = new Map<number, number>();

  for (const face of chosen) {
    for (const vertex of item(cage.faces, face)) {
      if (!lifted.has(vertex)) {
        lifted.set(vertex, cage.positions.length + lifted.size);
      }
    }
  }

  const sides = new Set(
    chosen.flatMap((id) => {
      const face = item(cage.faces, id);

      return face.map(
        (a, corner) => `${a}:${item(face, (corner + 1) % face.length)}`
      );
    })
  );

  const walls = [...sides].flatMap((side) => {
    const [a = 0, b = 0] = side.split(":").map(Number);

    return sides.has(`${b}:${a}`)
      ? []
      : [[a, b, lifted.get(b) ?? 0, lifted.get(a) ?? 0]];
  });

  const caps = chosen.map((face) =>
    item(cage.faces, face).map((vertex) => lifted.get(vertex) ?? vertex)
  );

  const kept = cage.faces.filter((_, face) => !inside.has(face));
  const first = kept.length + walls.length;
  const faces = [...kept, ...walls, ...caps];

  return {
    cage: {
      positions: [
        ...cage.positions,
        ...[...lifted.keys()].map((vertex) => item(cage.positions, vertex)),
      ],
      faces,
    },
    origins: sameOrigins(
      cage.positions.length,
      cage.positions.length + lifted.size
    ),
    vertices: [...lifted.values()],
    faces: caps.map((_, index) => first + index),
  };
};

const cutRungs = (
  cage: typeof Cage.Type,
  { rungs, shares }: typeof EngineMove.cases.Cut.Type
): typeof Edited.Type | undefined => {
  const [share, ...others] = shares;

  if (share === undefined || others.length > 0) {
    return undefined;
  }

  const middles = new Map(
    rungs.flatMap(([a, b], index) => [
      [`${a}:${b}`, cage.positions.length + index],
      [`${b}:${a}`, cage.positions.length + index],
    ])
  );

  const faces = cage.faces.flatMap((face) => {
    const corner = face.findIndex((a, place) =>
      middles.has(`${a}:${item(face, (place + 1) % face.length)}`)
    );

    if (corner === -1 || face.length !== 4) {
      return [face];
    }

    const [a, b, c, d] = [0, 1, 2, 3].map((step) =>
      item(face, (corner + step) % 4)
    );

    const one = middles.get(`${a}:${b}`);
    const two = middles.get(`${c}:${d}`);

    return a === undefined ||
      b === undefined ||
      c === undefined ||
      d === undefined ||
      one === undefined ||
      two === undefined
      ? [face]
      : [
          [a, one, two, d],
          [one, b, c, two],
        ];
  });

  return {
    cage: {
      positions: [
        ...cage.positions,
        ...rungs.map(([a, b]) =>
          lerp(item(cage.positions, a), item(cage.positions, b), share)
        ),
      ],
      faces,
    },
    origins: sameOrigins(
      cage.positions.length,
      cage.positions.length + rungs.length
    ),
    vertices: rungs.map((_, index) => cage.positions.length + index),
    faces: [],
  };
};

const apply = (
  cage: typeof Cage.Type,
  move: typeof EngineMove.Type
): typeof Edited.Type | undefined =>
  Match.value(move).pipe(
    Match.tag("ExtrudeFaces", ({ faces }) => extrudeFaces(cage, faces)),
    Match.tag("DeleteFaces", ({ faces }) => {
      const doomed = new Set(faces);

      return {
        cage: {
          ...cage,
          faces: cage.faces.filter((_, face) => !doomed.has(face)),
        },
        origins: cage.positions.map((_, vertex) => vertex),
        vertices: [],
        faces: [],
      };
    }),
    Match.tag("Cut", (value) => cutRungs(cage, value)),
    Match.orElse(constUndefined)
  );

export const fakeEngine = () => {
  const saved = new Map<string, { cage: typeof Cage.Type; mirror: boolean }>();
  const calls: string[] = [];
  const state = { down: false };

  const answer = <A>(name: string, value: () => A) =>
    Effect.suspend(() => {
      calls.push(name);

      return state.down
        ? Effect.fail(
            new EngineUnavailable({ why: "the fake is switched off." })
          )
        : Effect.succeed(value());
    });

  const layer = Layer.succeed(
    ModelEngine,
    ModelEngine.of({
      edit: Effect.fn("FakeEngine.edit")(function* edit(cage, move) {
        const edited = yield* answer(move._tag, () => apply(cage, move));

        return (
          edited ??
          (yield* new EngineRefused({ why: `the fake can't do ${move._tag}.` }))
        );
      }),
      surface: Effect.fn("FakeEngine.surface")((cage, { mirror }) =>
        answer("Surface", () => (mirror ? mirrored(cage) : cage))
      ),
      save: Effect.fn("FakeEngine.save")(function* save(cage, options) {
        if (saved.has(options.name) && !options.replace) {
          return yield* new NameTaken({ model: options.name });
        }

        saved.set(options.name, { cage, mirror: options.mirror });

        return yield* answer("Save", () => ({
          files: [`${options.name}.blend`],
        }));
      }),
      open: Effect.fn("FakeEngine.open")(function* open(name) {
        const found = saved.get(name);

        return found === undefined
          ? yield* new EngineRefused({
              why: `there is no saved model called ${name}.`,
            })
          : yield* answer("Open", () => found);
      }),
    })
  );

  return {
    layer,
    calls,
    switchOff: Effect.sync(() => {
      state.down = true;
    }),
  };
};
