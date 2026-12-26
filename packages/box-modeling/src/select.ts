import { Effect, Match, Schema } from "effect";

import {
  cageBounds,
  edgeMiddle,
  edgeOnCentre,
  faceNormal,
  facePoints,
  isBoundary,
  loopThrough,
  positionOf,
  ringThrough,
  topologyOf,
  triangles,
} from "./cage.js";
import type { Topology } from "./cage.js";
import {
  NothingThere,
  GoneIds,
  TwoAnswers,
  WrongSelection,
} from "./failures.js";
import type { PickFailure } from "./failures.js";
import type { Form } from "./patch.js";
import {
  boundsOf,
  cross,
  distance,
  dot,
  item,
  lerp,
  mean,
  round,
  roundVec,
  sub,
  unit,
} from "./vector.js";
import type { Vec3 } from "./vector.js";
import { cameraOf, View } from "./view.js";

export const Kind = Schema.Literals(["vertices", "edges", "faces"]);

const Coordinate = Schema.Finite.check(
  Schema.isBetween({ minimum: -1e6, maximum: 1e6 })
);

export const Point = Schema.Struct({
  x: Schema.optionalKey(Coordinate),
  y: Schema.optionalKey(Coordinate),
  z: Schema.optionalKey(Coordinate),
}).annotate({
  description:
    "Millimetres. +X is the subject's left, -Y is the front, +Z is up. Leave out an axis that doesn't matter.",
});

const Ids = Schema.Array(Schema.String);

export const Pick = Schema.TaggedUnion({
  Near: {
    kind: Kind,
    at: Point,
    within: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThan(0))),
  },
  Seen: { kind: Kind, view: View, at: Point },
  Within: { kind: Kind, min: Point, max: Point },
  Facing: {
    towards: Schema.Literals(["-x", "+x", "-y", "+y", "-z", "+z"]),
    degrees: Schema.Finite.check(
      Schema.isBetween({ minimum: 1, maximum: 180 })
    ),
  },
  Loop: { at: Point },
  Ring: { at: Point },
  Rim: { at: Point },
  Ids: { kind: Kind, ids: Ids },
  All: { kind: Kind },
  Named: { name: Schema.String },
  Current: {},
}).annotate({
  description:
    "Near: closest to a point, or everything within a distance. Seen: the frontmost part at a spot in one view, like a click. Within: wholly inside a box. Facing: faces pointing one way. Loop, Ring, Rim: the edge loop, the ring of parallel edges, or the open border nearest a point. Ids: names read from a picture, like 12.3 for the third point of move 12, or 12.3~14.0 for the edge between two points. They stay the same through later moves. Named: a ring or group named with box_name. Current: what is selected now.",
});

export interface Selected {
  readonly kind: typeof Kind.Type;
  readonly ids: readonly number[];
}

export const nothing: Selected = { kind: "vertices", ids: [] };

const axes = ["x", "y", "z"] as const;

export const describePoint = (point: typeof Point.Type) =>
  axes
    .flatMap((axis) => {
      const value = point[axis];

      return value === undefined ? [] : [`${axis} ${round(value)}`];
    })
    .join(", ");

const gapTo = (point: typeof Point.Type, target: Vec3) =>
  Math.hypot(
    ...axes.map((axis, index) => {
      const value = point[axis];

      return value === undefined ? 0 : item(target, index) - value;
    })
  );

const gapSeen = (
  point: typeof Point.Type,
  target: Vec3,
  sees: readonly [boolean, boolean, boolean]
) =>
  Math.hypot(
    ...axes.map((axis, index) => {
      const value = point[axis];

      return value === undefined || !item(sees, index)
        ? 0
        : item(target, index) - value;
    })
  );

export const itemsOf = (topology: Topology, kind: typeof Kind.Type) =>
  Match.value(kind).pipe(
    Match.when("vertices", () => topology.cage.positions.map((_, id) => id)),
    Match.when("edges", () => topology.edges.map((_, id) => id)),
    Match.when("faces", () => topology.cage.faces.map((_, id) => id)),
    Match.exhaustive
  );

export const verticesOf = (topology: Topology, { kind, ids }: Selected) => [
  ...new Set(
    ids.flatMap((id) =>
      Match.value(kind).pipe(
        Match.when("vertices", () => [id]),
        Match.when("edges", () => [...item(topology.edges, id)]),
        Match.when("faces", () => [...item(topology.cage.faces, id)]),
        Match.exhaustive
      )
    )
  ),
];

export const middleOf = (
  topology: Topology,
  kind: typeof Kind.Type,
  id: number
) =>
  mean(
    verticesOf(topology, { kind, ids: [id] }).map((vertex) =>
      positionOf(topology.cage, vertex)
    )
  );

export const convert = (
  topology: Topology,
  selected: Selected,
  kind: typeof Kind.Type
): Selected => {
  if (selected.kind === kind) {
    return selected;
  }

  const inside = new Set(verticesOf(topology, selected));

  return {
    kind,
    ids: itemsOf(topology, kind).filter((id) =>
      verticesOf(topology, { kind, ids: [id] }).every((v) => inside.has(v))
    ),
  };
};

export const border = (topology: Topology, faces: readonly number[]) => {
  const inside = new Set(faces);

  return topology.edges.flatMap((_, edge) => {
    const beside = item(topology.edgeFaces, edge);

    return beside.filter((face) => inside.has(face)).length === 1 &&
      !isBoundary(topology, edge)
      ? [edge]
      : [];
  });
};

const innerOf = (topology: Topology, vertices: ReadonlySet<number>) =>
  new Set(
    [...vertices].filter((vertex) =>
      item(topology.vertexEdges, vertex).every((edge) =>
        item(topology.edges, edge).every((end) => vertices.has(end))
      )
    )
  );

const outerOf = (topology: Topology, vertices: ReadonlySet<number>) =>
  new Set(
    [...vertices].flatMap((vertex) =>
      item(topology.vertexFaces, vertex).flatMap((face) => [
        ...item(topology.cage.faces, face),
      ])
    )
  );

export const grow = (
  topology: Topology,
  selected: Selected,
  steps: number
): Selected => {
  let vertices = new Set(verticesOf(topology, selected));

  for (let step = 0; step < Math.abs(steps); step += 1) {
    vertices =
      steps > 0 ? outerOf(topology, vertices) : innerOf(topology, vertices);
  }

  return convert(
    topology,
    { kind: "vertices", ids: [...vertices] },
    selected.kind
  );
};

export const partName = (
  form: Form,
  topology: Topology,
  kind: typeof Kind.Type,
  id: number
) =>
  Match.value(kind).pipe(
    Match.when("vertices", () => item(form.points, id)),
    Match.when("faces", () => item(form.faces, id)),
    Match.when("edges", () =>
      item(topology.edges, id)
        .map((vertex) => item(form.points, vertex))
        .join("~")
    ),
    Match.exhaustive
  );

const flipped = (name: string, known: ReadonlyMap<string, number>) =>
  known.has(name) ? name : name.split("~").toReversed().join("~");

const closest = (candidates: readonly number[], gap: (id: number) => number) =>
  candidates
    .map((id) => ({ id, gap: gap(id) }))
    .toSorted((a, b) => a.gap - b.gap);

export const nearestEdge = Effect.fnUntraced(function* nearestEdge(
  topology: Topology,
  point: typeof Point.Type,
  looked: string
): Effect.fn.Return<number, typeof PickFailure.Type> {
  const away = itemsOf(topology, "edges").filter(
    (edge) => !(isBoundary(topology, edge) && edgeOnCentre(topology, edge))
  );

  const [first, second] = closest(away, (edge) =>
    gapTo(point, edgeMiddle(topology, edge))
  );

  if (first === undefined) {
    return yield* new NothingThere({ looked });
  }

  if (second !== undefined && second.gap - first.gap < 1e-3) {
    return yield* new TwoAnswers({
      looked,
      choices: [first, second]
        .map(
          ({ id }) =>
            `one with its middle at (${roundVec(edgeMiddle(topology, id)).join(", ")})`
        )
        .join(" and "),
    });
  }

  return first.id;
});

export interface EdgeSpot {
  readonly edge: number;
  readonly share: number;
}

export const nearestOnEdge = (topology: Topology, point: typeof Point.Type) => {
  const spots = topology.edges.map(([a, b], edge) => {
    const from = positionOf(topology.cage, a);
    const to = positionOf(topology.cage, b);

    const target = axes.map((axis, index) => ({
      value: point[axis],
      from: item(from, index),
      run: item(to, index) - item(from, index),
    }));

    const known = target.flatMap(({ value, ...rest }) =>
      value === undefined ? [] : [{ value, ...rest }]
    );

    const size = known.reduce((total, { run }) => total + run * run, 0);

    const along = known.reduce(
      (total, { value, from: origin, run }) => total + (value - origin) * run,
      0
    );

    const share = size === 0 ? 0.5 : Math.min(1, Math.max(0, along / size));

    return { edge, share, gap: gapTo(point, lerp(from, to, share)) };
  });

  return spots.toSorted((a, b) => a.gap - b.gap)[0];
};

const rayHits = (
  topology: Topology,
  view: typeof View.Type,
  point: typeof Point.Type
) => {
  const camera = cameraOf(view);
  const { min, max } = cageBounds(topology.cage);

  const spot: Vec3 = [
    point.x ?? (min[0] + max[0]) / 2,
    point.y ?? (min[1] + max[1]) / 2,
    point.z ?? (min[2] + max[2]) / 2,
  ];

  const target = camera.project(spot);

  return triangles(topology.cage)
    .flatMap(({ face, corners }) => {
      const [a, b, c] = corners.map((vertex) =>
        camera.project(positionOf(topology.cage, vertex))
      );

      if (a === undefined || b === undefined || c === undefined) {
        return [];
      }

      const area =
        (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

      if (Math.abs(area) < 1e-9) {
        return [];
      }

      const second =
        ((target[0] - a[0]) * (c[1] - a[1]) -
          (target[1] - a[1]) * (c[0] - a[0])) /
        area;

      const third =
        ((b[0] - a[0]) * (target[1] - a[1]) -
          (b[1] - a[1]) * (target[0] - a[0])) /
        area;

      const inside =
        second >= -1e-6 && third >= -1e-6 && second + third <= 1.000001;

      return inside
        ? [
            {
              face,
              depth: a[2] + (b[2] - a[2]) * second + (c[2] - a[2]) * third,
            },
          ]
        : [];
    })
    .toSorted((one, other) => one.depth - other.depth);
};

const seen = (
  topology: Topology,
  { kind, view, at: point }: typeof Pick.cases.Seen.Type
): readonly number[] => {
  const [hit] = rayHits(topology, view, point);

  if (hit === undefined) {
    return [];
  }

  if (kind === "faces") {
    return [hit.face];
  }

  const candidates =
    kind === "edges"
      ? item(topology.faceEdges, hit.face)
      : item(topology.cage.faces, hit.face);

  const { sees } = cameraOf(view);

  const [best] = closest(candidates, (id) =>
    gapSeen(point, middleOf(topology, kind, id), sees)
  );

  return best === undefined ? [] : [best.id];
};

const isInside = (
  min: typeof Point.Type,
  max: typeof Point.Type,
  point: Vec3
) =>
  axes.every((axis, index) => {
    const value = item(point, index);

    return (
      value >= (min[axis] ?? Number.NEGATIVE_INFINITY) - 1e-6 &&
      value <= (max[axis] ?? Number.POSITIVE_INFINITY) + 1e-6
    );
  });

const directions = {
  "-x": [-1, 0, 0],
  "+x": [1, 0, 0],
  "-y": [0, -1, 0],
  "+y": [0, 1, 0],
  "-z": [0, 0, -1],
  "+z": [0, 0, 1],
} as const satisfies Record<string, Vec3>;

const describePick = Match.type<typeof Pick.Type>().pipe(
  Match.tagsExhaustive({
    Near: ({ kind, at: point, within }) =>
      `${kind} near ${describePoint(point)}${within === undefined ? "" : ` within ${within} mm`}`,
    Seen: ({ kind, view, at: point }) =>
      `${kind} seen in the ${view} view at ${describePoint(point)}`,
    Within: ({ kind, min, max }) =>
      `${kind} between (${describePoint(min)}) and (${describePoint(max)})`,
    Facing: ({ towards, degrees }) =>
      `faces pointing within ${degrees} degrees of ${towards}`,
    Loop: ({ at: point }) => `an edge loop near ${describePoint(point)}`,
    Ring: ({ at: point }) => `an edge ring near ${describePoint(point)}`,
    Rim: ({ at: point }) => `an open border near ${describePoint(point)}`,
    Ids: ({ kind, ids }) => `${kind} numbered ${ids.join(", ")}`,
    All: ({ kind }) => `all ${kind}`,
    Named: ({ name }) => `anything named ${name}`,
    Current: () => "the current selection, which is empty",
  })
);

const rimNear = (topology: Topology, point: typeof Point.Type) => {
  const rims = topology.edges.flatMap((_, edge) =>
    isBoundary(topology, edge) ? [edge] : []
  );

  const offCentre = rims.filter((edge) =>
    item(topology.edges, edge).some(
      (vertex) => Math.abs(positionOf(topology.cage, vertex)[0]) > 1e-4
    )
  );

  const [best] = closest(offCentre, (edge) =>
    gapTo(point, edgeMiddle(topology, edge))
  );

  if (best === undefined) {
    return [];
  }

  const allowed = new Set(offCentre);
  const found = new Set([best.id]);
  const queue = [best.id];

  for (const edge of queue) {
    for (const vertex of item(topology.edges, edge)) {
      for (const next of item(topology.vertexEdges, vertex)) {
        if (allowed.has(next) && !found.has(next)) {
          found.add(next);
          queue.push(next);
        }
      }
    }
  }

  return [...found];
};

export const resolvePick = Effect.fnUntraced(function* resolvePick(
  form: Form,
  topology: Topology,
  current: Selected,
  pick: typeof Pick.Type
): Effect.fn.Return<Selected, typeof PickFailure.Type> {
  const looked = describePick(pick);

  const found = yield* Match.valueTags(pick, {
    Near: ({ kind, at: point, within }) => {
      const ranked = closest(itemsOf(topology, kind), (id) =>
        gapTo(point, middleOf(topology, kind, id))
      );

      const chosen =
        within === undefined
          ? ranked.slice(0, 1)
          : ranked.filter(({ gap }) => gap <= within);

      return Effect.succeed<Selected>({
        kind,
        ids: chosen.map(({ id }) => id),
      });
    },
    Seen: (value) =>
      Effect.succeed<Selected>({
        kind: value.kind,
        ids: seen(topology, value),
      }),
    Within: ({ kind, min, max }) =>
      Effect.succeed<Selected>({
        kind,
        ids: itemsOf(topology, kind).filter((id) =>
          verticesOf(topology, { kind, ids: [id] }).every((vertex) =>
            isInside(min, max, positionOf(topology.cage, vertex))
          )
        ),
      }),
    Facing: ({ towards, degrees }) => {
      const limit = Math.cos((degrees * Math.PI) / 180);

      return Effect.succeed<Selected>({
        kind: "faces",
        ids: itemsOf(topology, "faces").filter(
          (face) =>
            dot(faceNormal(topology.cage, face), directions[towards]) >= limit
        ),
      });
    },
    Loop: ({ at: point }) =>
      nearestEdge(topology, point, looked).pipe(
        Effect.map((edge): Selected => ({
          kind: "edges",
          ids: loopThrough(topology, edge).edges,
        }))
      ),
    Ring: ({ at: point }) =>
      nearestEdge(topology, point, looked).pipe(
        Effect.map((edge): Selected => ({
          kind: "edges",
          ids: ringThrough(topology, edge).rungs.flatMap(([a, b]) => {
            const id = topology.edgeBetween(a, b);

            return id === undefined ? [] : [id];
          }),
        }))
      ),
    Rim: ({ at: point }) =>
      Effect.succeed<Selected>({
        kind: "edges",
        ids: rimNear(topology, point),
      }),
    Ids: ({ kind, ids }) => {
      const known = new Map(
        itemsOf(topology, kind).map((id) => [
          partName(form, topology, kind, id),
          id,
        ])
      );

      const missing = ids.filter((name) => !known.has(flipped(name, known)));

      return missing.length > 0
        ? Effect.fail(new GoneIds({ kind, missing: missing.join(", ") }))
        : Effect.succeed<Selected>({
            kind,
            ids: ids.flatMap((name) => {
              const id = known.get(flipped(name, known));

              return id === undefined ? [] : [id];
            }),
          });
    },
    All: ({ kind }) =>
      Effect.succeed<Selected>({ kind, ids: itemsOf(topology, kind) }),
    Named: ({ name }) =>
      Effect.succeed<Selected>({
        kind: "vertices",
        ids: form.names.get(name)?.vertices ?? [],
      }),
    Current: () => Effect.succeed(current),
  });

  if (found.ids.length > 0) {
    return found;
  }

  return yield* new NothingThere({
    looked: Pick.guards.Named(pick)
      ? `${looked}. The names here are ${[...form.names.keys()].join(", ") || "none"}`
      : looked,
  });
});

export const resolvePicks = Effect.fnUntraced(function* resolvePicks(
  form: Form,
  topology: Topology,
  current: Selected,
  picks: readonly (typeof Pick.Type)[]
): Effect.fn.Return<Selected, typeof PickFailure.Type> {
  const wanted = picks.length === 0 ? [Pick.cases.Current.make({})] : picks;

  // oxlint-disable-next-line unicorn/no-array-method-this-argument -- Effect.forEach is the Effect combinator, not Array#forEach with a thisArg.
  const found = yield* Effect.forEach(wanted, (pick: typeof Pick.Type) =>
    resolvePick(form, topology, current, pick)
  );

  const kinds = new Set(found.map(({ kind }) => kind));
  const [first] = found;

  if (first === undefined || kinds.size > 1) {
    return yield* new WrongSelection({
      move: "A selection",
      needs: "picks that are all vertices, all edges or all faces",
    });
  }

  return {
    kind: first.kind,
    ids: [...new Set(found.flatMap(({ ids }) => [...ids]))],
  };
});

export const Selection = Schema.Struct({
  kind: Kind,
  count: Schema.Int,
  middle: Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite]),
  size: Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite]),
  ids: Schema.optionalKey(Ids),
});

const ID_LIMIT = 40;

export const summarise = (
  form: Form,
  topology: Topology,
  selected: Selected
): typeof Selection.Type => {
  const points = verticesOf(topology, selected).map((vertex) =>
    positionOf(topology.cage, vertex)
  );

  const { min, max } = boundsOf(points);

  const summary = {
    kind: selected.kind,
    count: selected.ids.length,
    middle: roundVec(mean(points)),
    size: roundVec(sub(max, min)),
  };

  return selected.ids.length > 0 && selected.ids.length <= ID_LIMIT
    ? {
        ...summary,
        ids: selected.ids.map((id) =>
          partName(form, topology, selected.kind, id)
        ),
      }
    : summary;
};

export const chainOf = (topology: Topology, edges: readonly number[]) => {
  const inside = new Set(edges);

  const beside = (vertex: number) =>
    item(topology.vertexEdges, vertex).filter((edge) => inside.has(edge));

  const vertices = [
    ...new Set(edges.flatMap((edge) => [...item(topology.edges, edge)])),
  ];

  const start =
    vertices.find((vertex) => beside(vertex).length === 1) ?? vertices[0];

  const ordered = start === undefined ? [] : [start];
  const used = new Set<number>();

  for (const vertex of ordered) {
    const next = beside(vertex).find((edge) => !used.has(edge));

    if (next !== undefined) {
      used.add(next);
      const [a, b] = item(topology.edges, next);

      ordered.push(a === vertex ? b : a);
    }
  }

  const closed = ordered.length > 1 && ordered.at(-1) === start;
  const forks = vertices.some((vertex) => beside(vertex).length > 2);

  return forks || ordered.length === 0 || used.size !== inside.size
    ? undefined
    : { vertices: closed ? ordered.slice(0, -1) : ordered, closed };
};

export const triangleNormal = (a: Vec3, b: Vec3, c: Vec3) =>
  unit(cross(sub(b, a), sub(c, a)));

export const reach = (topology: Topology, vertex: number, other: number) =>
  distance(positionOf(topology.cage, vertex), positionOf(topology.cage, other));

export const faceMiddle = (topology: Topology, face: number) =>
  mean(facePoints(topology.cage, face));

export { Pick as Picked };

export interface NamedSelection {
  readonly kind: typeof Kind.Type;
  readonly names: readonly string[];
}

export const namesOf = (
  form: Form,
  { kind, ids }: Selected
): NamedSelection => {
  const topology = topologyOf(form.cage);

  return { kind, names: ids.map((id) => partName(form, topology, kind, id)) };
};

export const settledNames = (
  { kind, names }: NamedSelection,
  revision: number
): NamedSelection => ({
  kind,
  names: names.map((name) => name.replaceAll("+.", `${revision}.`)),
});

export const findNamed = (
  form: Form,
  { kind, names }: NamedSelection
): Selected => {
  const topology = topologyOf(form.cage);

  const known = new Map(
    itemsOf(topology, kind).map((id) => [
      partName(form, topology, kind, id),
      id,
    ])
  );

  return {
    kind,
    ids: names.flatMap((name) => {
      const id = known.get(flipped(name, known));

      return id === undefined ? [] : [id];
    }),
  };
};
