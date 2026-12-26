import { Schema } from "effect";

import {
  add,
  boundsOf,
  cross,
  item,
  mean,
  mirrorX,
  sub,
  unit,
  Vector,
} from "./vector.js";
import type { Vec3 } from "./vector.js";

export const Face = Schema.Array(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
).check(Schema.isMinLength(3));

export const Cage = Schema.Struct({
  positions: Schema.Array(Vector),
  faces: Schema.Array(Face),
});

export type Edge = readonly [number, number];

export const emptyCage: typeof Cage.Type = { positions: [], faces: [] };

export const CENTRE = 1e-4;

export const onCentre = (point: Vec3) => Math.abs(point[0]) <= CENTRE;

const edgeKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);

export interface Topology {
  readonly cage: typeof Cage.Type;
  readonly edges: readonly Edge[];
  readonly faceEdges: readonly (readonly number[])[];
  readonly edgeFaces: readonly (readonly number[])[];
  readonly vertexEdges: readonly (readonly number[])[];
  readonly vertexFaces: readonly (readonly number[])[];
  readonly edgeBetween: (a: number, b: number) => number | undefined;
}

const connect = (cage: typeof Cage.Type): Topology => {
  const edges: Edge[] = [];
  const index = new Map<string, number>();
  const edgeFaces: number[][] = [];
  const vertexEdges: number[][] = cage.positions.map(() => []);
  const vertexFaces: number[][] = cage.positions.map(() => []);

  const faceEdges = cage.faces.map((face, faceId) =>
    face.map((a, corner) => {
      const b = item(face, (corner + 1) % face.length);
      const key = edgeKey(a, b);
      const known = index.get(key);
      const id = known ?? edges.length;

      if (known === undefined) {
        index.set(key, id);
        edges.push([a, b]);
        edgeFaces.push([]);
        item(vertexEdges, a).push(id);
        item(vertexEdges, b).push(id);
      }

      item(edgeFaces, id).push(faceId);
      item(vertexFaces, a).push(faceId);

      return id;
    })
  );

  return {
    cage,
    edges,
    faceEdges,
    edgeFaces,
    vertexEdges,
    vertexFaces,
    edgeBetween: (a, b) => index.get(edgeKey(a, b)),
  };
};

const connected = new WeakMap<typeof Cage.Type, Topology>();

export const topologyOf = (cage: typeof Cage.Type): Topology => {
  const made = connected.get(cage) ?? connect(cage);

  connected.set(cage, made);

  return made;
};

export const positionOf = (cage: typeof Cage.Type, vertex: number) =>
  item(cage.positions, vertex);

export const facePoints = (cage: typeof Cage.Type, face: number) =>
  item(cage.faces, face).map((vertex) => positionOf(cage, vertex));

export const newell = (points: readonly Vec3[]): Vec3 => {
  let total: Vec3 = [0, 0, 0];

  for (const [corner, point] of points.entries()) {
    total = add(
      total,
      cross(point, item(points, (corner + 1) % points.length))
    );
  }

  return total;
};

export const faceNormal = (cage: typeof Cage.Type, face: number) =>
  unit(newell(facePoints(cage, face)));

export const vertexNormals = (
  cage: typeof Cage.Type,
  mirror: boolean
): Vec3[] => {
  const totals: Vec3[] = cage.positions.map(() => [0, 0, 0]);

  for (const [id, face] of cage.faces.entries()) {
    const normal = newell(facePoints(cage, id));

    for (const vertex of face) {
      totals[vertex] = add(item(totals, vertex), normal);
    }
  }

  return totals.map((total, vertex) =>
    unit(
      mirror && onCentre(positionOf(cage, vertex))
        ? [0, total[1], total[2]]
        : total
    )
  );
};

export const edgeMiddle = (topology: Topology, edge: number) =>
  mean(item(topology.edges, edge).map((v) => positionOf(topology.cage, v)));

export const otherEnd = (edge: Edge, vertex: number) =>
  edge[0] === vertex ? edge[1] : edge[0];

export const isBoundary = (topology: Topology, edge: number) =>
  item(topology.edgeFaces, edge).length === 1;

export const edgeOnCentre = (topology: Topology, edge: number) =>
  item(topology.edges, edge).every((v) =>
    onCentre(positionOf(topology.cage, v))
  );

export const WalkEnd = Schema.Literals([
  "closed",
  "centre",
  "boundary",
  "pole",
  "not-a-quad",
]);

export interface Loop {
  readonly edges: readonly number[];
  readonly vertices: readonly number[];
  readonly ends: readonly [typeof WalkEnd.Type, typeof WalkEnd.Type];
}

interface LoopStep {
  readonly next: number | undefined;
  readonly end: typeof WalkEnd.Type;
}

const nextInLoop = (
  topology: Topology,
  edge: number,
  vertex: number
): LoopStep => {
  const around = item(topology.vertexEdges, vertex);

  if (isBoundary(topology, edge)) {
    const next = around.find((id) => id !== edge && isBoundary(topology, id));

    return next !== undefined &&
      !edgeOnCentre(topology, edge) &&
      edgeOnCentre(topology, next)
      ? { next: undefined, end: "centre" }
      : { next, end: "boundary" };
  }

  if (around.some((id) => isBoundary(topology, id))) {
    return {
      next: undefined,
      end: onCentre(positionOf(topology.cage, vertex)) ? "centre" : "boundary",
    };
  }

  if (around.length !== 4) {
    return { next: undefined, end: "pole" };
  }

  const beside = new Set(item(topology.edgeFaces, edge));

  const next = around.find(
    (id) =>
      id !== edge &&
      item(topology.edgeFaces, id).every((face) => !beside.has(face))
  );

  return { next, end: "pole" };
};

const walkLoop = (topology: Topology, start: number, from: number) => {
  const edges: number[] = [];
  const vertices: number[] = [];
  const passed = new Set([start]);
  let edge = start;
  let vertex = from;

  for (;;) {
    const { next, end } = nextInLoop(topology, edge, vertex);

    if (next === undefined) {
      return { edges, vertices, end };
    }

    if (next === start) {
      return { edges, vertices, end: "closed" as const };
    }

    if (passed.has(next)) {
      return { edges, vertices, end: "pole" as const };
    }

    passed.add(next);
    vertex = otherEnd(item(topology.edges, next), vertex);
    edge = next;
    edges.push(next);
    vertices.push(vertex);
  }
};

export const loopThrough = (topology: Topology, start: number): Loop => {
  const [a, b] = item(topology.edges, start);
  const ahead = walkLoop(topology, start, b);

  if (ahead.end === "closed") {
    return {
      edges: [start, ...ahead.edges],
      vertices: [a, b, ...ahead.vertices.slice(0, -1)],
      ends: ["closed", "closed"],
    };
  }

  const behind = walkLoop(topology, start, a);

  return {
    edges: [...behind.edges.toReversed(), start, ...ahead.edges],
    vertices: [...behind.vertices.toReversed(), a, b, ...ahead.vertices],
    ends: [behind.end, ahead.end],
  };
};

export interface Ring {
  readonly rungs: readonly Edge[];
  readonly faces: readonly number[];
  readonly ends: readonly [typeof WalkEnd.Type, typeof WalkEnd.Type];
}

const acrossQuad = (face: readonly number[], [a, b]: Edge): Edge => {
  const size = face.length;
  const first = face.indexOf(a);
  const forward = item(face, (first + 1) % size) === b;

  return forward
    ? [item(face, (first + 3) % size), item(face, (first + 2) % size)]
    : [item(face, (first + 1) % size), item(face, (first + 2) % size)];
};

const walkRing = (topology: Topology, rung: Edge, start: number) => {
  const rungs: Edge[] = [];
  const faces: number[] = [];
  const first = topology.edgeBetween(rung[0], rung[1]);
  let current = rung;
  let faceId = start;

  for (;;) {
    const face = item(topology.cage.faces, faceId);

    if (face.length !== 4) {
      return { rungs, faces, end: "not-a-quad" as const };
    }

    current = acrossQuad(face, current);
    faces.push(faceId);
    const edge = topology.edgeBetween(current[0], current[1]);

    if (
      edge === undefined ||
      edge === first ||
      faces.length > topology.edges.length
    ) {
      return { rungs, faces, end: "closed" as const };
    }

    rungs.push(current);
    const passed = faceId;
    const next = item(topology.edgeFaces, edge).find((id) => id !== passed);

    if (next === undefined) {
      return {
        rungs,
        faces,
        end: edgeOnCentre(topology, edge)
          ? ("centre" as const)
          : ("boundary" as const),
      };
    }

    faceId = next;
  }
};

const startEnd = (topology: Topology, edge: number): typeof WalkEnd.Type =>
  edgeOnCentre(topology, edge) ? "centre" : "boundary";

export const ringThrough = (topology: Topology, start: number): Ring => {
  const rung = item(topology.edges, start);
  const [first, second] = item(topology.edgeFaces, start);

  const ahead =
    first === undefined
      ? { rungs: [], faces: [], end: startEnd(topology, start) }
      : walkRing(topology, rung, first);

  if (ahead.end === "closed") {
    return {
      rungs: [rung, ...ahead.rungs],
      faces: ahead.faces,
      ends: ["closed", "closed"],
    };
  }

  const behind =
    second === undefined
      ? { rungs: [], faces: [], end: startEnd(topology, start) }
      : walkRing(topology, rung, second);

  return {
    rungs: [...behind.rungs.toReversed(), rung, ...ahead.rungs],
    faces: [...behind.faces.toReversed(), ...ahead.faces],
    ends: [behind.end, ahead.end],
  };
};

export const compactWith = (cage: typeof Cage.Type) => {
  const used = new Set(cage.faces.flat());
  const renamed = new Map<number, number>();

  const positions = cage.positions.filter((_, vertex) => {
    const keep = used.has(vertex);

    if (keep) {
      renamed.set(vertex, renamed.size);
    }

    return keep;
  });

  return {
    renamed,
    cage: {
      positions,
      faces: cage.faces.map((face) =>
        face.map((vertex) => renamed.get(vertex) ?? 0)
      ),
    },
  };
};

export const compact = (cage: typeof Cage.Type): typeof Cage.Type =>
  compactWith(cage).cage;

export const withTwin = (cage: typeof Cage.Type): typeof Cage.Type => {
  const offset = cage.positions.length;

  const twin = cage.positions.map((point, vertex) =>
    onCentre(point) ? vertex : offset + vertex
  );

  const used = [...cage.positions, ...cage.positions.map(mirrorX)];

  return {
    positions: used,
    faces: [
      ...cage.faces,
      ...cage.faces.map((face) =>
        face.map((vertex) => item(twin, vertex)).toReversed()
      ),
    ],
  };
};

export const mirrored = (cage: typeof Cage.Type): typeof Cage.Type =>
  compact(withTwin(cage));

export const cageBounds = (cage: typeof Cage.Type) => boundsOf(cage.positions);

export const Counts = Schema.Struct({
  vertices: Schema.Int,
  faces: Schema.Int,
  quads: Schema.Int,
  triangles: Schema.Int,
  ngons: Schema.Int,
});

export const countsOf = (cage: typeof Cage.Type): typeof Counts.Type => ({
  vertices: cage.positions.length,
  faces: cage.faces.length,
  quads: cage.faces.filter(({ length }) => length === 4).length,
  triangles: cage.faces.filter(({ length }) => length === 3).length,
  ngons: cage.faces.filter(({ length }) => length > 4).length,
});

export const triangles = (cage: typeof Cage.Type) =>
  cage.faces.flatMap((face, id) =>
    face.slice(2).map((_, corner) => ({
      face: id,
      corners: [
        item(face, 0),
        item(face, corner + 1),
        item(face, corner + 2),
      ] as const,
    }))
  );

export const flatThrough = (points: readonly Vec3[]) => {
  const centre = mean(points);
  let [xx, xy, xz, yy, yz, zz] = [0, 0, 0, 0, 0, 0];

  for (const point of points) {
    const [x, y, z] = sub(point, centre);

    xx += x * x;
    xy += x * y;
    xz += x * z;
    yy += y * y;
    yz += y * z;
    zz += z * z;
  }

  const across: readonly { readonly size: number; readonly normal: Vec3 }[] = [
    {
      size: yy * zz - yz * yz,
      normal: [yy * zz - yz * yz, xz * yz - xy * zz, xy * yz - xz * yy],
    },
    {
      size: xx * zz - xz * xz,
      normal: [xz * yz - xy * zz, xx * zz - xz * xz, xy * xz - yz * xx],
    },
    {
      size: xx * yy - xy * xy,
      normal: [xy * yz - xz * yy, xy * xz - yz * xx, xx * yy - xy * xy],
    },
  ];

  const [best] = across.toSorted((a, b) => b.size - a.size);
  const spread = xx + yy + zz;

  return best === undefined || best.size <= spread * spread * 1e-12
    ? undefined
    : { centre, normal: unit(best.normal) };
};

export const plane = (points: readonly Vec3[]) => {
  const centre = mean(points);
  const normal = unit(newell(points.map((point) => sub(point, centre))));

  return { centre, normal };
};
