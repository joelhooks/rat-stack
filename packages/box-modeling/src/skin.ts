import { Schema } from "effect";

import { topologyOf } from "./cage.js";
import type { BothSides } from "./morph.js";
import { distance, item, Vector } from "./vector.js";
import type { Vec3 } from "./vector.js";

const Matrix = Schema.Array(Schema.Finite).check(
  Schema.isMinLength(16),
  Schema.isMaxLength(16)
);

export const Joint = Schema.Struct({
  name: Schema.NonEmptyString,
  parent: Schema.NullOr(Schema.NonEmptyString),
  rest: Matrix.annotate({
    description:
      "Where the joint rests in the model, as a 4 by 4 matrix, column by column.",
  }),
  end: Schema.optionalKey(Vector),
});

export const Skeleton = Schema.Array(Joint);

export const Pulls = Schema.Array(
  Schema.Tuple([
    Schema.NonEmptyString,
    Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
  ])
)
  .check(Schema.isMinLength(1), Schema.isMaxLength(4))
  .annotate({
    description: "Up to 4 joints and how strongly each pulls, adding up to 1.",
  });

export type Weights = ReadonlyMap<string, typeof Pulls.Type>;

export const Pose = Schema.Record(
  Schema.String,
  Schema.Union([
    Schema.Struct({
      turn: Schema.Struct({
        x: Schema.optionalKey(Schema.Finite),
        y: Schema.optionalKey(Schema.Finite),
        z: Schema.optionalKey(Schema.Finite),
      }),
    }),
    Schema.Struct({ local: Matrix }),
  ])
).annotate({
  description:
    "Joints to turn, in degrees from rest about their own axes (x, then z, then y), or as whole local matrices, column by column.",
});

export const weightsName = (part: string | null) =>
  part === null ? ":weights" : `${part}/:weights`;

const HELD = 4;

const PASSES = 200;

const strongest = (sums: ReadonlyMap<string, number>) => {
  const kept = [...sums]
    .filter(([, share]) => share > 1e-9)
    .toSorted(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))
    .slice(0, HELD);

  let total = 0;

  for (const [, share] of kept) {
    total += share;
  }

  return kept.map(([joint, share]): readonly [string, number] => [
    joint,
    share / total,
  ]);
};

export const settledWeights = (whole: BothSides, held: Weights): Weights => {
  const stored = new Map(
    whole.points.flatMap((id) => {
      const pulls = held.get(id);

      return pulls === undefined ? [] : [[id, pulls] as const];
    })
  );

  const unknown = whole.points.flatMap((id, vertex) =>
    stored.has(id) ? [] : [vertex]
  );

  if (stored.size === 0 || unknown.length === 0) {
    return stored;
  }

  const topology = topologyOf(whole.cage);

  const around = unknown.map((vertex) => ({
    id: item(whole.points, vertex),
    ends: item(topology.vertexEdges, vertex).flatMap((edge) =>
      item(topology.edges, edge)
        .filter((end) => end !== vertex)
        .map((end) => ({
          id: item(whole.points, end),
          pull:
            1 /
            Math.max(
              distance(
                item(whole.cage.positions, vertex),
                item(whole.cage.positions, end)
              ),
              1e-6
            ),
        }))
    ),
  }));

  const blended = new Map<string, ReadonlyMap<string, number>>();

  const at = (id: string) => {
    const known = stored.get(id);

    return known === undefined ? blended.get(id) : new Map(known);
  };

  for (let pass = 0; pass < PASSES; pass += 1) {
    let step = 0;

    for (const { id, ends } of around) {
      const sums = new Map<string, number>();
      let total = 0;

      for (const { id: end, pull } of ends) {
        const shares = at(end);

        total += shares === undefined ? 0 : pull;

        for (const [joint, share] of shares ?? []) {
          sums.set(joint, (sums.get(joint) ?? 0) + share * pull);
        }
      }

      const before = blended.get(id);

      if (total > 0) {
        const now = new Map(
          [...sums].map(([joint, sum]) => [joint, sum / total])
        );

        for (const [joint, share] of now) {
          step = Math.max(step, Math.abs(share - (before?.get(joint) ?? 0)));
        }

        blended.set(id, now);
      }
    }

    if (step < 1e-7) {
      break;
    }
  }

  return new Map([
    ...stored,
    ...[...blended].map(([id, sums]) => [id, strongest(sums)] as const),
  ]);
};

type Rows = readonly number[];

const times = (a: Rows, b: Rows) =>
  Array.from({ length: 16 }, (_, place) => {
    const row = place % 4;
    const column = Math.floor(place / 4);
    let sum = 0;

    for (let k = 0; k < 4; k += 1) {
      sum += item(a, k * 4 + row) * item(b, column * 4 + k);
    }

    return sum;
  });

const backwards = (m: Rows): Rows => {
  const at = (row: number, column: number) => item(m, column * 4 + row);

  const minor = (row: number, column: number) => {
    const [a = 0, b = 0] = [0, 1, 2].filter((k) => k !== row);
    const [c = 0, d = 0] = [0, 1, 2].filter((k) => k !== column);

    return at(a, c) * at(b, d) - at(a, d) * at(b, c);
  };

  const size =
    at(0, 0) * minor(0, 0) - at(0, 1) * minor(0, 1) + at(0, 2) * minor(0, 2);

  const turned = (row: number, column: number) =>
    (((row + column) % 2 === 0 ? 1 : -1) * minor(column, row)) / size;

  const shift = [0, 1, 2].map(
    (row) =>
      -(
        turned(row, 0) * at(0, 3) +
        turned(row, 1) * at(1, 3) +
        turned(row, 2) * at(2, 3)
      )
  );

  return [0, 1, 2, 3].flatMap((column) =>
    [0, 1, 2, 3].map((row) => {
      if (row === 3) {
        return column === 3 ? 1 : 0;
      }

      return column === 3 ? item(shift, row) : turned(row, column);
    })
  );
};

const about = (axis: 0 | 1 | 2, degrees: number): Rows => {
  const angle = (degrees * Math.PI) / 180;
  const [c, s] = [Math.cos(angle), Math.sin(angle)];

  const [a, b] = (
    [
      [1, 2],
      [2, 0],
      [0, 1],
    ] as const
  )[axis];

  const m: number[] = Array.from({ length: 16 }, (_, place) =>
    place % 5 === 0 ? 1 : 0
  );

  m[a * 4 + a] = c;
  m[a * 4 + b] = s;
  m[b * 4 + a] = -s;
  m[b * 4 + b] = c;

  return m;
};

export const movesOf = (
  skeleton: typeof Skeleton.Type,
  pose: typeof Pose.Type
): ReadonlyMap<string, Rows> => {
  const rests = new Map(skeleton.map(({ name, rest }) => [name, rest]));
  const posed = new Map<string, Rows>();

  for (const { name, parent, rest } of skeleton) {
    const above = parent === null ? undefined : rests.get(parent);
    const local = above === undefined ? rest : times(backwards(above), rest);
    const set = pose[name];
    let own: Rows = local;

    if (set !== undefined && "local" in set) {
      own = set.local;
    } else if (set !== undefined) {
      const { x = 0, y = 0, z = 0 } = set.turn;

      own = times(times(times(local, about(0, x)), about(2, z)), about(1, y));
    }

    const over = parent === null ? undefined : posed.get(parent);

    posed.set(name, over === undefined ? own : times(over, own));
  }

  return new Map(
    skeleton.map(({ name, rest }) => [
      name,
      times(posed.get(name) ?? rest, backwards(rest)),
    ])
  );
};

const through = (m: Rows, [x, y, z]: Vec3): Vec3 => [
  item(m, 0) * x + item(m, 4) * y + item(m, 8) * z + item(m, 12),
  item(m, 1) * x + item(m, 5) * y + item(m, 9) * z + item(m, 13),
  item(m, 2) * x + item(m, 6) * y + item(m, 10) * z + item(m, 14),
];

export const bent = (
  positions: readonly Vec3[],
  points: readonly string[],
  weights: Weights,
  moves: ReadonlyMap<string, Rows>
): readonly Vec3[] =>
  positions.map((point, vertex) => {
    const pulls = weights.get(item(points, vertex));

    if (pulls === undefined) {
      return point;
    }

    let [x, y, z] = [0, 0, 0];

    for (const [joint, share] of pulls) {
      const move = moves.get(joint);
      const [a, b, c] = move === undefined ? point : through(move, point);

      x += a * share;
      y += b * share;
      z += c * share;
    }

    return [x, y, z];
  });

const isUpright = (m: Rows) => {
  const at = (row: number, column: number) => item(m, column * 4 + row);

  const size =
    at(0, 0) * (at(1, 1) * at(2, 2) - at(1, 2) * at(2, 1)) -
    at(0, 1) * (at(1, 0) * at(2, 2) - at(1, 2) * at(2, 0)) +
    at(0, 2) * (at(1, 0) * at(2, 1) - at(1, 1) * at(2, 0));

  return (
    [0, 1, 2].every((column) => Math.abs(at(3, column)) < 1e-9) &&
    Math.abs(at(3, 3) - 1) < 1e-9 &&
    Math.abs(size) > 1e-9
  );
};

const NOT_UPRIGHT =
  "isn't a placement. It needs 16 numbers column by column, with the position in the 13th to 15th and 0, 0, 0, 1 as its last row, and it can't be flat.";

export const faultInPose = (pose: typeof Pose.Type) => {
  const [bad] = Object.entries(pose).flatMap(([joint, set]) =>
    "local" in set && !isUpright(set.local) ? [joint] : []
  );

  return bad === undefined ? null : `the matrix for ${bad} ${NOT_UPRIGHT}`;
};

export const faultInSkeleton = (skeleton: typeof Skeleton.Type) => {
  const met = new Set<string>();

  for (const { name, parent, rest } of skeleton) {
    if (!isUpright(rest)) {
      return `the rest matrix of ${name} ${NOT_UPRIGHT}`;
    }

    if (met.has(name)) {
      return `${name} is in it twice.`;
    }

    if (parent !== null && !met.has(parent)) {
      return `${name} comes before its parent ${parent}.`;
    }

    met.add(name);
  }

  return null;
};

export const faultInWeights = (
  weights: Weights,
  points: ReadonlySet<string>,
  joints: ReadonlySet<string>
) => {
  for (const [id, pulls] of weights) {
    let total = 0;

    for (const [joint, share] of pulls) {
      total += share;

      if (!joints.has(joint)) {
        return `${id} follows ${joint}, and the skeleton has no such joint.`;
      }
    }

    if (!points.has(id)) {
      return `there is no point ${id} here.`;
    }

    if (Math.abs(total - 1) > 1e-6) {
      return `the pulls on ${id} add up to ${total}, not 1.`;
    }

    if (new Set(pulls.map(([joint]) => joint)).size < pulls.length) {
      return `${id} names a joint twice.`;
    }
  }

  return null;
};
