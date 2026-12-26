import { Match, Schema } from "effect";

import {
  flatThrough,
  onCentre,
  plane,
  positionOf,
  vertexNormals,
} from "./cage.js";
import type { Cage, Edge, Topology } from "./cage.js";
import { chainOf, Point } from "./select.js";
import {
  add,
  cross,
  distance,
  dot,
  item,
  lerp,
  mean,
  mirrorX,
  scale,
  sub,
  turn,
  unit,
} from "./vector.js";
import type { Vec3 } from "./vector.js";

export const Soft = Schema.Struct({
  radius: Schema.Finite.check(Schema.isGreaterThan(0)),
  form: Schema.optionalKey(
    Schema.Literals(["smooth", "round", "sharp", "even"])
  ),
  through: Schema.optionalKey(Schema.Literals(["surface", "space"])),
}).annotate({
  description:
    "Soft falloff in millimetres. `surface` measures along the mesh, so an upper lip leaves the lower lip alone; `space` measures straight through.",
});

export const Turn = Schema.Struct({
  axis: Schema.Literals(["x", "y", "z"]),
  degrees: Schema.Finite,
});

export const Motion = Schema.Struct({
  by: Schema.optionalKey(Point),
  out: Schema.optionalKey(Schema.Finite),
  turn: Schema.optionalKey(Turn),
  size: Schema.optionalKey(Point),
  about: Schema.optionalKey(Point),
  soft: Schema.optionalKey(Soft),
});

export const Path = Schema.Array(
  Schema.Struct({
    to: Point,
    size: Schema.optionalKey(
      Schema.Finite.check(Schema.isGreaterThan(0)).annotate({
        description:
          "How big the end is there, against how big it was at the start. 0.5 is half.",
      })
    ),
  })
)
  .check(Schema.isMinLength(1), Schema.isMaxLength(40))
  .annotate({
    description:
      "Where the middle of the end goes at each step. Leave out an axis to keep the last one.",
  });

export interface Refused {
  readonly why: string;
}

export interface Moved {
  readonly cage: typeof Cage.Type;
  readonly furthest: number;
  readonly notes: readonly string[];
}

const falloffs = {
  smooth: (t: number) => 3 * t * t - 2 * t * t * t,
  round: (t: number) => Math.sqrt(Math.max(0, 1 - (1 - t) * (1 - t))),
  sharp: (t: number) => t * t,
  even: (t: number) => t,
} as const;

const surfaceDistances = (
  topology: Topology,
  from: readonly number[],
  radius: number
) => {
  const best = new Map(from.map((vertex) => [vertex, 0]));
  const queue = from.map((vertex) => ({ vertex, gap: 0 }));

  while (queue.length > 0) {
    queue.sort((a, b) => b.gap - a.gap);
    const next = queue.pop();

    if (next !== undefined && next.gap <= (best.get(next.vertex) ?? radius)) {
      for (const edge of item(topology.vertexEdges, next.vertex)) {
        const [a, b] = item(topology.edges, edge);
        const other = a === next.vertex ? b : a;

        const gap =
          next.gap +
          distance(
            positionOf(topology.cage, next.vertex),
            positionOf(topology.cage, other)
          );

        if (gap < radius && gap < (best.get(other) ?? Infinity)) {
          best.set(other, gap);
          queue.push({ vertex: other, gap });
        }
      }
    }
  }

  return best;
};

const weightsOf = (
  topology: Topology,
  vertices: readonly number[],
  soft: typeof Soft.Type | undefined
) => {
  if (soft === undefined) {
    return new Map(vertices.map((vertex) => [vertex, 1]));
  }

  const chosen = new Set(vertices);
  const { cage } = topology;

  const gaps =
    soft.through === "space"
      ? new Map(
          cage.positions.map((point, vertex) => [
            vertex,
            chosen.has(vertex)
              ? 0
              : Math.min(
                  ...vertices.map((other) =>
                    distance(point, positionOf(cage, other))
                  )
                ),
          ])
        )
      : surfaceDistances(topology, vertices, soft.radius);

  const form = falloffs[soft.form ?? "smooth"];

  return new Map(
    [...gaps].flatMap(([vertex, gap]) =>
      gap < soft.radius ? [[vertex, form(1 - gap / soft.radius)]] : []
    )
  );
};

export const settle = (
  before: typeof Cage.Type,
  after: typeof Cage.Type,
  mirror: boolean
): Moved => {
  let pulled = 0;
  let clipped = 0;
  let furthest = 0;

  const positions = after.positions.map((point, vertex): Vec3 => {
    const old = positionOf(before, vertex);

    const settled = ((): Vec3 => {
      if (!mirror) {
        return point;
      }

      if (onCentre(old)) {
        pulled += onCentre(point) ? 0 : 1;

        return [0, point[1], point[2]];
      }

      if (point[0] < 0) {
        clipped += 1;

        return [0, point[1], point[2]];
      }

      return point;
    })();

    furthest = Math.max(furthest, distance(old, settled));

    return settled;
  });

  return {
    cage: { ...after, positions },
    furthest,
    notes: [
      ...(pulled > 0
        ? [`${pulled} middle points stayed on the middle line`]
        : []),
      ...(clipped > 0
        ? [`${clipped} points reached the middle line and stopped there`]
        : []),
    ],
  };
};

export const moveVertices = (
  topology: Topology,
  vertices: readonly number[],
  motion: typeof Motion.Type,
  mirror: boolean
): Moved => {
  const { cage } = topology;
  const weights = weightsOf(topology, vertices, motion.soft);
  const middle = mean(vertices.map((vertex) => positionOf(cage, vertex)));

  const straddles =
    mirror && vertices.some((vertex) => onCentre(positionOf(cage, vertex)));

  const ownPivot: Vec3 = [
    motion.about?.x ?? (straddles ? 0 : middle[0]),
    motion.about?.y ?? middle[1],
    motion.about?.z ?? middle[2],
  ];

  const normals =
    motion.out === undefined ? undefined : vertexNormals(cage, mirror);

  const { size, turn: spin, by, out } = motion;

  const axis: Vec3 = [
    spin?.axis === "x" ? 1 : 0,
    spin?.axis === "y" ? 1 : 0,
    spin?.axis === "z" ? 1 : 0,
  ];

  const positions = cage.positions.map((point, vertex) => {
    const weight = weights.get(vertex);

    if (weight === undefined) {
      return point;
    }

    const arm = sub(point, ownPivot);

    const sized: Vec3 = [
      arm[0] * (1 + ((size?.x ?? 1) - 1) * weight),
      arm[1] * (1 + ((size?.y ?? 1) - 1) * weight),
      arm[2] * (1 + ((size?.z ?? 1) - 1) * weight),
    ];

    const turned =
      spin === undefined ? sized : turn(sized, axis, spin.degrees * weight);

    const shifted = add(
      add(ownPivot, turned),
      scale([by?.x ?? 0, by?.y ?? 0, by?.z ?? 0], weight)
    );

    return normals === undefined
      ? shifted
      : add(shifted, scale(item(normals, vertex), (out ?? 0) * weight));
  });

  return settle(cage, { ...cage, positions }, mirror);
};

export interface Placement {
  readonly vertices: readonly number[];
  readonly to: typeof Point.Type;
}

export const placeVertices = (
  cage: typeof Cage.Type,
  placements: readonly Placement[],
  mirror: boolean
): Moved => {
  const targets = new Map(
    placements.flatMap(({ vertices, to }) =>
      vertices.map((vertex) => [vertex, to] as const)
    )
  );

  const positions = cage.positions.map((point, vertex): Vec3 => {
    const to = targets.get(vertex);

    return to === undefined
      ? point
      : [to.x ?? point[0], to.y ?? point[1], to.z ?? point[2]];
  });

  return settle(cage, { ...cage, positions }, mirror);
};

export const Shaping = Schema.Literals([
  "relax",
  "flatten",
  "circle",
  "even",
]).annotate({
  description:
    "relax averages each point with its neighbours; flatten puts them on one plane; circle rounds a loop; even spaces a loop's points equally along its own path.",
});

const relaxed = (
  topology: Topology,
  vertices: readonly number[],
  mirror: boolean
) => {
  const { cage } = topology;

  return new Map(
    vertices.map((vertex) => {
      const here = positionOf(cage, vertex);

      const around = item(topology.vertexEdges, vertex).map((edge) => {
        const [a, b] = item(topology.edges, edge);

        return positionOf(cage, a === vertex ? b : a);
      });

      const reflected =
        mirror && onCentre(here)
          ? [
              ...around,
              ...around.flatMap((p) => (onCentre(p) ? [] : [mirrorX(p)])),
            ]
          : around;

      return [vertex, mean(reflected)] as const;
    })
  );
};

const flattened = (
  cage: typeof Cage.Type,
  vertices: readonly number[],
  mirror: boolean
) => {
  const points = vertices.map((vertex) => positionOf(cage, vertex));
  const straddles = mirror && points.some(onCentre);

  const fit = flatThrough(
    straddles ? [...points, ...points.map(mirrorX)] : points
  );

  return fit === undefined
    ? undefined
    : new Map(
        vertices.map((vertex, index) => {
          const point = item(points, index);
          const off = dot(sub(point, fit.centre), fit.normal);

          return [vertex, sub(point, scale(fit.normal, off))] as const;
        })
      );
};

const wholeRing = (
  cage: typeof Cage.Type,
  vertices: readonly number[],
  closed: boolean
) => {
  const points = vertices.map((vertex) => positionOf(cage, vertex));

  return closed
    ? points
    : [...points, ...points.slice(1, -1).toReversed().map(mirrorX)];
};

const circled = (
  cage: typeof Cage.Type,
  vertices: readonly number[],
  closed: boolean
) => {
  const ring = wholeRing(cage, vertices, closed);
  const { centre, normal } = plane(ring);

  const flat = ring.map((point) =>
    sub(point, scale(normal, dot(sub(point, centre), normal)))
  );

  const radius =
    flat.reduce((total, point) => total + distance(point, centre), 0) /
    flat.length;

  const first = unit(sub(item(flat, 0), centre));
  const second = cross(normal, first);
  const step = (2 * Math.PI) / ring.length;

  const offsets = flat.map((point, index) => {
    const arm = sub(point, centre);
    const angle = Math.atan2(dot(arm, second), dot(arm, first));
    const gap = angle - step * index;

    return Math.atan2(Math.sin(gap), Math.cos(gap));
  });

  const shift = closed
    ? offsets.reduce((total, gap) => total + gap, 0) / offsets.length
    : 0;

  return new Map(
    vertices.map((vertex, index) => {
      const angle = shift + step * index;

      return [
        vertex,
        add(
          centre,
          add(
            scale(first, radius * Math.cos(angle)),
            scale(second, radius * Math.sin(angle))
          )
        ),
      ] as const;
    })
  );
};

const evened = (
  cage: typeof Cage.Type,
  vertices: readonly number[],
  closed: boolean
) => {
  const points = vertices.map((vertex) => positionOf(cage, vertex));
  const path = closed ? [...points, item(points, 0)] : points;

  const marks = path.map((_, index) =>
    path
      .slice(1, index + 1)
      .reduce(
        (total, point, step) => total + distance(point, item(path, step)),
        0
      )
  );

  const total = item(marks, marks.length - 1);
  const step = total / (path.length - 1);

  return new Map(
    vertices.map((vertex, index) => {
      const wanted = step * index;

      const leg = Math.max(
        1,
        marks.findIndex((mark) => mark >= wanted - 1e-9)
      );

      const start = item(marks, leg - 1);
      const run = item(marks, leg) - start;

      return [
        vertex,
        lerp(
          item(path, leg - 1),
          item(path, leg),
          run === 0 ? 0 : (wanted - start) / run
        ),
      ] as const;
    })
  );
};

export const tidyVertices = (
  topology: Topology,
  vertices: readonly number[],
  edges: readonly number[],
  how: typeof Shaping.Type,
  amount: number,
  mirror: boolean
): Moved | Refused => {
  const { cage } = topology;

  const chain =
    how === "circle" || how === "even" ? chainOf(topology, edges) : undefined;

  if ((how === "circle" || how === "even") && chain === undefined) {
    return { why: "it needs one unbroken loop of edges." };
  }

  const closed = chain?.closed ?? false;
  const line = chain?.vertices ?? vertices;

  const halfLoop =
    mirror &&
    !closed &&
    onCentre(positionOf(cage, item(line, 0))) &&
    onCentre(positionOf(cage, item(line, line.length - 1)));

  if (how === "circle" && !closed && !halfLoop) {
    return { why: "the loop has open ends that aren't on the middle line." };
  }

  const goals = Match.value(how).pipe(
    Match.when("relax", () => relaxed(topology, vertices, mirror)),
    Match.when("flatten", () => flattened(cage, vertices, mirror)),
    Match.when("circle", () => circled(cage, line, closed)),
    Match.when("even", () => evened(cage, line, closed)),
    Match.exhaustive
  );

  if (goals === undefined) {
    return { why: "those points sit on one line, so they fit many planes." };
  }

  const positions = cage.positions.map((point, vertex) => {
    const goal = goals.get(vertex);

    return goal === undefined ? point : lerp(point, goal, amount);
  });

  return settle(cage, { ...cage, positions }, mirror);
};

const railFrom = (
  topology: Topology,
  chain: ReadonlySet<number>,
  vertex: number,
  face: number
) => {
  const corners = item(topology.cage.faces, face);
  const place = corners.indexOf(vertex);

  const beside = [
    item(corners, (place + 1) % corners.length),
    item(corners, (place + corners.length - 1) % corners.length),
  ];

  return beside.find((other) => {
    const edge = topology.edgeBetween(vertex, other);

    return edge !== undefined && !chain.has(edge);
  });
};

const runsForward = (face: readonly number[], a: number, b: number) =>
  item(face, (face.indexOf(a) + 1) % face.length) === b;

export const slideLoop = (
  topology: Topology,
  edges: readonly number[],
  towards: typeof Point.Type,
  share: number,
  mirror: boolean
): Moved | Refused => {
  const { cage } = topology;
  const chain = chainOf(topology, edges);

  if (chain === undefined) {
    return { why: "it needs one unbroken loop of edges." };
  }

  const line = chain.closed
    ? [...chain.vertices, item(chain.vertices, 0)]
    : chain.vertices;

  const inside = new Set(edges);

  const rails = ([true, false] as const).map((forward) => {
    const found = new Map<number, number>();

    for (const [step, a] of line.slice(0, -1).entries()) {
      const b = item(line, step + 1);
      const edge = topology.edgeBetween(a, b);

      const face =
        edge === undefined
          ? undefined
          : item(topology.edgeFaces, edge).find(
              (id) => runsForward(item(cage.faces, id), a, b) === forward
            );

      if (face !== undefined) {
        for (const vertex of [a, b]) {
          const end = railFrom(topology, inside, vertex, face);

          if (end !== undefined) {
            found.set(vertex, end);
          }
        }
      }
    }

    const ends = [...found.values()].map((vertex) => positionOf(cage, vertex));
    const goal = mean(ends);

    const gap = Math.hypot(
      ...(["x", "y", "z"] as const).map((axis, index) => {
        const value = towards[axis];

        return value === undefined ? 0 : item(goal, index) - value;
      })
    );

    return { found, gap: ends.length === 0 ? Infinity : gap };
  });

  const [best] = rails.toSorted((a, b) => a.gap - b.gap);

  if (best === undefined || best.found.size < chain.vertices.length) {
    return {
      why: "some points in the loop have no edge to slide along on that side.",
    };
  }

  const positions = cage.positions.map((point, vertex) => {
    const end = best.found.get(vertex);

    return end === undefined
      ? point
      : lerp(point, positionOf(cage, end), share);
  });

  return settle(cage, { ...cage, positions }, mirror);
};

export const spreadCuts = (
  cage: typeof Cage.Type,
  rungs: readonly Edge[],
  shares: readonly number[]
): readonly Vec3[] =>
  rungs.flatMap(([a, b]) =>
    shares.map((share) => lerp(positionOf(cage, a), positionOf(cage, b), share))
  );

const turnBetween = (from: Vec3, to: Vec3) => {
  const axis = cross(from, to);

  const degrees =
    (Math.atan2(Math.hypot(...axis), dot(from, to)) * 180) / Math.PI;

  return { axis, degrees };
};

export interface EndPose {
  readonly middle: Vec3;
  readonly facing: Vec3;
}

export const endPose = (
  topology: Topology,
  vertices: readonly number[],
  ring: readonly number[],
  mirror: boolean
): EndPose => {
  const { cage } = topology;
  const own = vertices.map((vertex) => positionOf(cage, vertex));
  const straddles = mirror && own.some(onCentre);

  const whole = straddles
    ? [
        ...own,
        ...own.flatMap((point) => (onCentre(point) ? [] : [mirrorX(point)])),
      ]
    : own;

  const line = ring.map((vertex) => positionOf(cage, vertex));

  const closed =
    straddles &&
    onCentre(item(line, 0)) &&
    onCentre(item(line, line.length - 1))
      ? [...line, ...line.slice(1, -1).toReversed().map(mirrorX)]
      : line;

  return { middle: mean(whole), facing: plane(closed).normal };
};

export interface Station {
  readonly middle: Vec3;
  readonly facing: Vec3;
  readonly growth: number;
}

export const stationsOf = (
  start: EndPose,
  path: typeof Path.Type
): readonly Station[] => {
  const middles: Vec3[] = [start.middle];

  for (const { to } of path) {
    const last = item(middles, middles.length - 1);

    middles.push([to.x ?? last[0], to.y ?? last[1], to.z ?? last[2]]);
  }

  return path.map(({ size = 1 }, step) => {
    const here = item(middles, step + 1);
    const before = item(middles, step);
    const after = middles[step + 2];
    const arriving = unit(sub(here, before));

    const facing =
      after === undefined
        ? arriving
        : unit(add(arriving, unit(sub(after, here))));

    return {
      middle: here,
      facing,
      growth: size / (step === 0 ? 1 : (item(path, step - 1).size ?? 1)),
    };
  });
};

export const poseEnd = (
  cage: typeof Cage.Type,
  vertices: readonly number[],
  from: EndPose,
  to: Station,
  mirror: boolean
): Moved => {
  const moving = new Set(vertices);
  const { axis, degrees } = turnBetween(from.facing, to.facing);

  return settle(
    cage,
    {
      ...cage,
      positions: cage.positions.map((point, vertex) =>
        moving.has(vertex)
          ? add(
              to.middle,
              scale(turn(sub(point, from.middle), axis, degrees), to.growth)
            )
          : point
      ),
    },
    mirror
  );
};
