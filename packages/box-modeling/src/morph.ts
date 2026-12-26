import { compact, onCentre, topologyOf } from "./cage.js";
import type { Cage } from "./cage.js";
import type { LandedMove } from "./ledger.js";
import { emptyModel } from "./model.js";
import type { Model } from "./model.js";
import type { Named } from "./names.js";
import type { Form, Patch } from "./patch.js";
import { add, distance, fine, item, mirrorX, sub } from "./vector.js";
import type { Vec3 } from "./vector.js";

const OTHER = "R";

const STILL: Vec3 = [0, 0, 0];

export const otherSide = (id: string) => `${id}${OTHER}`;

export const ownSide = (id: string) =>
  id.endsWith(OTHER) ? id.slice(0, -OTHER.length) : id;

export type Offsets = ReadonlyMap<string, Vec3>;

export type Mix = Readonly<Record<string, number>>;

export const morphName = (part: string | null, morph: string) =>
  part === null ? morph : `${part}/${morph}`;

export interface BothSides {
  readonly cage: typeof Cage.Type;
  readonly points: readonly string[];
  readonly faces: readonly string[];
  readonly twins: ReadonlyMap<number, number>;
}

const twoSided = (piece: Form): BothSides => {
  if (!piece.mirror) {
    return { ...piece, twins: new Map() };
  }

  const across = piece.cage.positions.flatMap((point, vertex) =>
    onCentre(point) ? [] : [vertex]
  );

  const size = piece.cage.positions.length;
  const twins = new Map(across.map((vertex, place) => [vertex, size + place]));

  return {
    twins,
    points: [
      ...piece.points,
      ...across.map((vertex) => otherSide(item(piece.points, vertex))),
    ],
    faces: [...piece.faces, ...piece.faces.map(otherSide)],
    cage: {
      positions: [
        ...piece.cage.positions,
        ...across.map((vertex) => mirrorX(item(piece.cage.positions, vertex))),
      ],
      faces: [
        ...piece.cage.faces,
        ...piece.cage.faces.map((face) =>
          face.map((vertex) => twins.get(vertex) ?? vertex).toReversed()
        ),
      ],
    },
  };
};

const doubled = new WeakMap<Form, BothSides>();

export const bothSides = (piece: Form): BothSides => {
  const made = doubled.get(piece) ?? twoSided(piece);

  doubled.set(piece, made);

  return made;
};

const bornAt = (id: string) => Number(ownSide(id).split(".")[0]);

const youngestIn = (stored: Offsets) => {
  let youngest = 0;

  for (const id of stored.keys()) {
    youngest = Math.max(youngest, bornAt(id));
  }

  return youngest;
};

const PASSES = 400;

const SETTLED = 1e-7;

export const settledOffsets = (whole: BothSides, stored: Offsets): Offsets => {
  const youngest = youngestIn(stored);

  const unknown = whole.points.flatMap((id, vertex) =>
    !stored.has(id) && bornAt(id) > youngest ? [vertex] : []
  );

  if (stored.size === 0 || unknown.length === 0) {
    return stored;
  }

  const topology = topologyOf(whole.cage);
  const filled = new Map(stored);

  const around = unknown.map((vertex) => {
    const here = item(whole.cage.positions, vertex);

    return {
      id: item(whole.points, vertex),
      ends: item(topology.vertexEdges, vertex).flatMap((edge) =>
        item(topology.edges, edge)
          .filter((end) => end !== vertex)
          .map((end) => ({
            id: item(whole.points, end),
            pull:
              1 /
              Math.max(distance(here, item(whole.cage.positions, end)), 1e-6),
          }))
      ),
    };
  });

  for (let pass = 0, step = 1; pass < PASSES && step > SETTLED; pass += 1) {
    step = 0;

    for (const { id, ends } of around) {
      let total = 0;
      let sum = STILL;

      for (const { id: end, pull } of ends) {
        const [x, y, z] = filled.get(end) ?? STILL;

        total += pull;
        sum = add(sum, [x * pull, y * pull, z * pull]);
      }

      const now: Vec3 =
        total === 0 ? STILL : [sum[0] / total, sum[1] / total, sum[2] / total];

      step = Math.max(step, distance(now, filled.get(id) ?? STILL));
      filled.set(id, now);
    }
  }

  return filled;
};

export const withZeros = (
  points: readonly string[],
  offsets: Offsets,
  madeOn: number
): Offsets => {
  const youngest = youngestIn(offsets);

  return new Map([
    ...offsets,
    ...points.flatMap((id) =>
      !offsets.has(id) && bornAt(id) > youngest && bornAt(id) <= madeOn
        ? [[id, STILL] as const]
        : []
    ),
  ]);
};

const isMoving = ([x, y, z]: Vec3) => x !== 0 || y !== 0 || z !== 0;

export const movingIn = (offsets: Offsets) =>
  [...offsets].flatMap(([id, by]) => (isMoving(by) ? [id] : []));

const placed = (
  whole: BothSides,
  layers: readonly (readonly [Offsets, number])[]
) => {
  const ready = layers.map(
    ([stored, share]) => [settledOffsets(whole, stored), share] as const
  );

  return whole.cage.positions.map((point, vertex) => {
    const id = item(whole.points, vertex);
    let now = point;

    for (const [offsets, share] of ready) {
      const [x, y, z] = offsets.get(id) ?? STILL;

      now = add(now, [x * share, y * share, z * share]);
    }

    return now;
  });
};

const sidedNames = (piece: Form, twins: ReadonlyMap<number, number>) => {
  const names = new Map<string, Named>();

  for (const [name, entry] of piece.names) {
    const across = entry.vertices.map((vertex) => twins.get(vertex) ?? vertex);
    const sided = /\.L(?=\.|$)/u;

    if (sided.test(name)) {
      names.set(name, { ...entry, locked: false });
      names.set(name.replace(sided, ".R"), {
        ...entry,
        locked: false,
        vertices: across,
      });
    } else {
      names.set(name, {
        ...entry,
        locked: false,
        vertices: [...new Set([...entry.vertices, ...across.toReversed()])],
      });
    }
  }

  return names;
};

export const morphed = (
  whole: Form,
  part: string | null,
  piece: Model,
  mix: Mix
): Model => {
  const both = bothSides(piece);

  const layers = Object.entries(mix).flatMap(([morph, share]) => {
    const stored = whole.morphs.get(morphName(part, morph));

    return stored === undefined || share === 0
      ? []
      : [[stored, share] as const];
  });

  return {
    ...emptyModel(false, piece.levels),
    cage: { faces: both.cage.faces, positions: placed(both, layers) },
    points: both.points,
    faces: both.faces,
    homes: both.faces.map(() => null),
    names: sidedNames(piece, both.twins),
  };
};

const sameFaces = (one: Form, two: Form) =>
  one.points.length === two.points.length &&
  one.points.every((id, vertex) => id === two.points[vertex]) &&
  one.cage.faces.length === two.cage.faces.length;

export const morphChange = (
  whole: Form,
  part: string | null,
  piece: Model,
  morph: string,
  before: Model,
  after: Model
): typeof Patch.Type | undefined => {
  if (!sameFaces(before, after)) {
    return undefined;
  }

  const stored: Offsets =
    whole.morphs.get(morphName(part, morph)) ?? new Map<string, Vec3>();

  const both = bothSides(piece);
  const { cage } = both;
  const settled = settledOffsets(both, stored);

  const points = after.points.flatMap((id, vertex) => {
    const now = item(after.cage.positions, vertex);

    if (
      distance(now, item(before.cage.positions, vertex)) <= 1e-9 &&
      (stored.has(id) || !settled.has(id))
    ) {
      return [];
    }

    return [
      {
        id,
        was: stored.get(id) ?? null,
        now: sub(now, item(cage.positions, vertex)),
      },
    ];
  });

  const still = after.points.every(
    (_, vertex) =>
      distance(
        item(after.cage.positions, vertex),
        item(before.cage.positions, vertex)
      ) <= 1e-9
  );

  return {
    points: [],
    faces: [],
    names: [],
    ...(still || points.length === 0
      ? undefined
      : { morphs: [{ name: morphName(part, morph), points }] }),
  };
};

const NOTICED = 0.05;

export interface Mark {
  readonly id: string;
  readonly why: "moved" | "new" | "gone" | "joint";
  readonly mm: number;
  readonly by: string;
  readonly revision: number;
}

export const marksOf = (
  piece: Form,
  offsets: Offsets,
  log: readonly LandedMove[],
  checked: number
) =>
  marksOn(
    piece,
    new Set(movingIn(settledOffsets(bothSides(piece), offsets)).map(ownSide)),
    log,
    checked
  );

export type JointChanges = ReadonlyMap<string, LandedMove>;

export const jointsChangedIn = (log: readonly LandedMove[]) => {
  const swaps = log.flatMap((move) => {
    const { skeleton } = move.patch;

    return skeleton === undefined ? [] : [{ move, skeleton }];
  });

  const known = new Map<number, JointChanges>();

  return (checked: number): JointChanges => {
    const since = swaps.filter(({ move }) => move.revision > checked);
    const [first] = since;

    if (first === undefined) {
      return new Map();
    }

    const { revision } = first.move;
    const said = known.get(revision);

    if (said !== undefined) {
      return said;
    }

    const now = new Map(
      since
        .at(-1)
        ?.skeleton.now?.map((joint) => [joint.name, JSON.stringify(joint)])
    );

    const changes = new Map(
      (first.skeleton.was ?? []).flatMap((joint) => {
        const old = JSON.stringify(joint);

        const cause = since.findLast(
          ({ skeleton }) =>
            JSON.stringify(
              skeleton.was?.find(({ name }) => name === joint.name)
            ) === old
        );

        return now.get(joint.name) === old || cause === undefined
          ? []
          : [[joint.name, cause.move] as const];
      })
    );

    known.set(revision, changes);

    return changes;
  };
};

export const marksOn = (
  piece: Form,
  touched: ReadonlySet<string>,
  log: readonly LandedMove[],
  checked: number
): readonly Mark[] => {
  const topology = topologyOf(piece.cage);

  const moved = new Map<
    string,
    { from: Vec3 | null; by: string; revision: number }
  >();

  for (const { revision, patch, by } of log) {
    if (revision > checked) {
      for (const { id, was } of patch.points) {
        const known = moved.get(id);

        moved.set(id, {
          from: known === undefined ? was : known.from,
          by,
          revision,
        });
      }
    }
  }

  const place = new Map(piece.points.map((id, vertex) => [id, vertex]));

  const stepOf = (vertex: number): Vec3 => {
    const from = moved.get(item(piece.points, vertex))?.from;

    return from === undefined || from === null
      ? STILL
      : sub(item(piece.cage.positions, vertex), from);
  };

  return [...touched].flatMap((id): Mark[] => {
    const change = moved.get(id);
    const vertex = place.get(id);

    if (vertex === undefined) {
      return change === undefined
        ? []
        : [
            {
              id,
              why: "gone",
              mm: 0,
              by: change.by,
              revision: change.revision,
            },
          ];
    }

    const around = item(topology.vertexEdges, vertex).flatMap((edge) =>
      item(topology.edges, edge).filter((end) => end !== vertex)
    );

    const fresh = around.flatMap((end) => {
      const known = moved.get(item(piece.points, end));

      return known?.from === null ? [known] : [];
    });

    const [added] = fresh;

    if (added !== undefined) {
      return [
        { id, why: "new", mm: 0, by: added.by, revision: added.revision },
      ];
    }

    const own = stepOf(vertex);

    const strain = Math.max(
      0,
      ...around.map((end) => distance(own, stepOf(end)))
    );

    const cause =
      change ??
      around.flatMap((end) => moved.get(item(piece.points, end)) ?? []).at(0);

    return strain > NOTICED && cause !== undefined
      ? [
          {
            id,
            why: "moved",
            mm: fine(strain),
            by: cause.by,
            revision: cause.revision,
          },
        ]
      : [];
  });
};

export const neutralOf = (piece: Model): Model => ({
  ...piece,
  cage: compact(bothSides(piece).cage),
  mirror: false,
});
