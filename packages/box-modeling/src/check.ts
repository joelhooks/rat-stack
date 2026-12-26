import { Schema } from "effect";

import {
  Counts,
  countsOf,
  isBoundary,
  edgeOnCentre,
  faceNormal,
  facePoints,
  mirrored,
  newell,
  onCentre,
  positionOf,
  topologyOf,
  triangles,
} from "./cage.js";
import type { Cage, Topology } from "./cage.js";
import type { Colour } from "./canvas.js";
import type { Tint } from "./look.js";
import { chainOf, faceMiddle, Point, triangleNormal } from "./select.js";
import {
  add,
  boundsOf,
  cross,
  distance,
  dot,
  item,
  mean,
  round,
  roundVec,
  scale,
  sub,
  Vector,
} from "./vector.js";
import type { Vec3 } from "./vector.js";

export const Feature = Schema.Struct({
  name: Schema.String,
  at: Point,
}).annotate({
  description:
    "A spot that should have clean rings round it, such as an eye or a mouth corner.",
});

const Pole = Schema.Struct({ edges: Schema.Int, at: Vector });

const RingReport = Schema.Struct({
  name: Schema.String,
  cleanRings: Schema.Int,
  stoppedBy: Schema.String,
});

const Crossing = Schema.Struct({ at: Vector });

const Thin = Schema.Struct({ mm: Schema.Finite, at: Vector });

export const CheckReport = Schema.Struct({
  counts: Counts,
  notQuads: Schema.Array(Schema.Struct({ sides: Schema.Int, at: Vector })),
  poles: Schema.Array(Pole),
  openBorders: Schema.Array(
    Schema.Struct({ edges: Schema.Int, middle: Vector })
  ),
  badEdges: Schema.Array(Vector),
  flippedFaces: Schema.Array(Vector),
  uselessFaces: Schema.Array(Vector).annotate({
    description:
      "Faces lying exactly on another, without area, or closing the middle line under a mirror",
  }),
  rings: Schema.Array(RingReport),
  symmetry: Schema.String,
  crossings: Schema.Array(Crossing),
  thinnest: Schema.NullOr(Thin),
  verdict: Schema.String,
});

const poleColours = new Map<number, Colour>([
  [3, [20, 120, 255]],
  [5, [230, 30, 60]],
]);

const manyColour: Colour = [170, 0, 190];

const badColour: Colour = [255, 0, 0];

const isPole = (topology: Topology, vertex: number, mirror: boolean) => {
  const edges = item(topology.vertexEdges, vertex);
  const point = positionOf(topology.cage, vertex);
  const rims = edges.filter((edge) => isBoundary(topology, edge));

  if (rims.length === 0) {
    return edges.length === 4 ? 0 : edges.length;
  }

  if (
    mirror &&
    onCentre(point) &&
    rims.every((e) => edgeOnCentre(topology, e))
  ) {
    const whole = rims.length + (edges.length - rims.length) * 2;

    return whole === 4 ? 0 : whole;
  }

  return 0;
};

const borders = (topology: Topology, mirror: boolean) => {
  const open = topology.edges.flatMap((_, edge) =>
    isBoundary(topology, edge) && !(mirror && edgeOnCentre(topology, edge))
      ? [edge]
      : []
  );

  const allowed = new Set(open);
  const used = new Set<number>();
  const groups: number[][] = [];

  for (const start of open) {
    if (!used.has(start)) {
      used.add(start);
      const group = [start];

      for (const edge of group) {
        for (const vertex of item(topology.edges, edge)) {
          for (const next of item(topology.vertexEdges, vertex)) {
            if (allowed.has(next) && !used.has(next)) {
              used.add(next);
              group.push(next);
            }
          }
        }
      }

      groups.push(group);
    }
  }

  return groups;
};

const ringEdges = (
  topology: Topology,
  inside: ReadonlySet<number>,
  mirror: boolean
) =>
  topology.edges.flatMap((_, edge) => {
    const beside = item(topology.edgeFaces, edge);
    const within = beside.filter((face) => inside.has(face)).length;

    return within === 1 &&
      beside.length === 2 &&
      !(mirror && edgeOnCentre(topology, edge))
      ? [edge]
      : [];
  });

const startPatches = (
  topology: Topology,
  spot: typeof Point.Type,
  mirror: boolean
) => {
  const gapTo = (point: Vec3) =>
    Math.hypot(
      ...(["x", "y", "z"] as const).map((axis, index) => {
        const value = spot[axis];

        return value === undefined ? 0 : item(point, index) - value;
      })
    );

  const middleOfRim = (group: readonly number[]) =>
    mean(
      group.flatMap((edge) =>
        item(topology.edges, edge).map((v) => positionOf(topology.cage, v))
      )
    );

  const rims = borders(topology, mirror).flatMap((group) => {
    const middle = middleOfRim(group);

    const reach = Math.max(
      ...group.flatMap((edge) =>
        item(topology.edges, edge).map((v) =>
          distance(positionOf(topology.cage, v), middle)
        )
      )
    );

    return gapTo(middle) < reach / 2
      ? [{ faces: new Set<number>(), edges: group }]
      : [];
  });

  const patchOf = (members: readonly number[]) => {
    const faces = new Set(members);

    return { faces, edges: ringEdges(topology, faces, mirror) };
  };

  const single = topology.cage.faces
    .map((_, face) => ({ face, gap: gapTo(faceMiddle(topology, face)) }))
    .toSorted((a, b) => a.gap - b.gap)
    .slice(0, NEARBY)
    .map(({ face }) => patchOf([face]));

  const meeting = topology.cage.positions
    .map((point, vertex) => ({ vertex, gap: gapTo(point) }))
    .toSorted((a, b) => a.gap - b.gap)
    .slice(0, NEARBY)
    .map(({ vertex }) => patchOf(item(topology.vertexFaces, vertex)));

  return [...rims, ...single, ...meeting];
};

const RING_LIMIT = 12;

const NEARBY = 8;

const PATCH_LIMIT = 3;

interface Patch {
  readonly faces: ReadonlySet<number>;
  readonly edges: readonly number[];
}

const countRings = (
  topology: Topology,
  name: string,
  start: Patch,
  mirror: boolean
): typeof RingReport.Type => {
  let { faces: inside, edges } = start;
  let clean = 0;
  let absorbed = 0;

  for (;;) {
    if (clean === RING_LIMIT) {
      return { name, cleanRings: clean, stoppedBy: "stopped counting" };
    }

    const chain = chainOf(topology, edges);

    if (chain === undefined) {
      return {
        name,
        cleanRings: clean,
        stoppedBy: "the next ring isn't one unbroken loop",
      };
    }

    const known = inside;

    const next = new Set(
      chain.vertices.flatMap((vertex) =>
        item(topology.vertexFaces, vertex).filter((face) => !known.has(face))
      )
    );

    const odd = [...next].find(
      (face) => item(topology.cage.faces, face).length !== 4
    );

    if (odd !== undefined) {
      return {
        name,
        cleanRings: clean,
        stoppedBy: `a face that isn't a quad at (${roundVec(faceMiddle(topology, odd)).join(", ")})`,
      };
    }

    if (
      next.size !== edges.length &&
      next.size > 0 &&
      clean === 0 &&
      inside.size > 0 &&
      absorbed < PATCH_LIMIT
    ) {
      absorbed += 1;
      inside = new Set([...inside, ...next]);
      edges = ringEdges(topology, inside, mirror);
      continue;
    }

    if (next.size !== edges.length) {
      const pole = chain.vertices
        .map((vertex) => ({ vertex, edges: isPole(topology, vertex, mirror) }))
        .find(({ edges: count }) => count > 0);

      return {
        name,
        cleanRings: clean,
        stoppedBy:
          pole === undefined
            ? "faces that run past instead of round"
            : `a pole with ${pole.edges} edges at (${roundVec(positionOf(topology.cage, pole.vertex)).join(", ")})`,
      };
    }

    inside = new Set([...inside, ...next]);
    edges = ringEdges(topology, inside, mirror);
    clean += 1;
  }
};

const ringsRound = (
  topology: Topology,
  { name, at: spot }: typeof Feature.Type,
  mirror: boolean
): typeof RingReport.Type =>
  startPatches(topology, spot, mirror)
    .map((start) => countRings(topology, name, start, mirror))
    .toSorted((a, b) => b.cleanRings - a.cleanRings)[0] ?? {
    name,
    cleanRings: 0,
    stoppedBy: "there is no model",
  };

const segmentHits = (
  from: Vec3,
  to: Vec3,
  [a, b, c]: readonly [Vec3, Vec3, Vec3]
) => {
  const run = sub(to, from);
  const one = sub(b, a);
  const two = sub(c, a);
  const p = cross(run, two);
  const size = dot(one, p);

  const flat = Math.abs(size) < 1e-12;

  const offset = sub(from, a);
  const u = dot(offset, p) / size;
  const q = cross(offset, one);
  const v = dot(run, q) / size;
  const share = dot(two, q) / size;

  return !flat && u >= 0 && v >= 0 && u + v <= 1 && share > 0
    ? share
    : undefined;
};

interface Tile {
  readonly corners: readonly [Vec3, Vec3, Vec3];
  readonly spots: readonly number[];
  readonly min: Vec3;
  readonly max: Vec3;
}

const tilesOf = (cage: typeof Cage.Type): readonly Tile[] => {
  const known = new Map<string, number>();

  const spots = cage.positions.map((point) => {
    const key = roundVec(scale(point, 10)).join(":");
    const spot = known.get(key) ?? known.size;

    known.set(key, spot);

    return spot;
  });

  return triangles(cage).map(({ corners }) => {
    const points = [
      positionOf(cage, corners[0]),
      positionOf(cage, corners[1]),
      positionOf(cage, corners[2]),
    ] as const;

    return {
      corners: points,
      spots: corners.map((corner) => item(spots, corner)),
      ...boundsOf(points),
    };
  });
};

const gridOf = (tiles: readonly Tile[], cell: number) => {
  const cells = new Map<string, number[]>();
  const place = (value: number) => Math.floor(value / cell);

  for (const [id, { min, max }] of tiles.entries()) {
    for (let x = place(min[0]); x <= place(max[0]); x += 1) {
      for (let y = place(min[1]); y <= place(max[1]); y += 1) {
        for (let z = place(min[2]); z <= place(max[2]); z += 1) {
          const key = `${x}:${y}:${z}`;
          const known = cells.get(key);

          if (known === undefined) {
            cells.set(key, [id]);
          } else {
            known.push(id);
          }
        }
      }
    }
  }

  return cells;
};

const crossingPoint = (one: Tile, two: Tile): Vec3 | undefined => {
  const pairs = [
    [one, two],
    [two, one],
  ] as const;

  for (const [from, into] of pairs) {
    for (const corner of [0, 1, 2]) {
      const start = item(from.corners, corner);
      const end = item(from.corners, (corner + 1) % 3);
      const share = segmentHits(start, end, into.corners);

      if (share !== undefined && share > 1e-4 && share < 1 - 1e-4) {
        return add(start, scale(sub(end, start), share));
      }
    }
  }

  return undefined;
};

const REPORT_LIMIT = 8;

const cellFor = (tiles: readonly Tile[]) => {
  let total = 0;
  let largest = 0;

  for (const { min, max } of tiles) {
    const size = distance(min, max);

    total += size;
    largest = Math.max(largest, size);
  }

  return Math.max((total / Math.max(1, tiles.length)) * 2, largest / 32, 1e-3);
};

const mayTouch = (one: Tile, two: Tile) =>
  one.min[0] <= two.max[0] &&
  two.min[0] <= one.max[0] &&
  one.min[1] <= two.max[1] &&
  two.min[1] <= one.max[1] &&
  one.min[2] <= two.max[2] &&
  two.min[2] <= one.max[2] &&
  !one.spots.some((spot) => two.spots.includes(spot));

export const crossingsOf = (surface: typeof Cage.Type) => {
  const tiles = tilesOf(surface);
  const { min, max } = boundsOf(surface.positions);
  const cell = cellFor(tiles);
  const apart = Math.max(distance(min, max) / 40, 1e-3);
  const found: Vec3[] = [];

  const homeOf = (one: Tile, two: Tile) =>
    ([0, 1, 2] as const)
      .map((axis) => Math.floor(Math.max(one.min[axis], two.min[axis]) / cell))
      .join(":");

  for (const [home, ids] of gridOf(tiles, cell)) {
    for (const [place, a] of ids.entries()) {
      const one = item(tiles, a);

      for (let next = place + 1; next < ids.length; next += 1) {
        const two = item(tiles, item(ids, next));

        if (mayTouch(one, two) && homeOf(one, two) === home) {
          const spot = crossingPoint(one, two);

          if (
            spot !== undefined &&
            found.length < REPORT_LIMIT &&
            found.every((other) => distance(other, spot) > apart)
          ) {
            found.push(spot);
          }
        }
      }
    }
  }

  return found;
};

export const thinnestOf = (surface: typeof Cage.Type) => {
  const tiles = tilesOf(surface);
  const { min, max } = boundsOf(surface.positions);
  const cell = Math.max(cellFor(tiles), distance(min, max) / 400);
  const grid = gridOf(tiles, cell);
  const normals = tiles.map(({ corners }) => triangleNormal(...corners));
  let best: { readonly mm: number; readonly at: Vec3 } | undefined;

  for (const [id, tile] of tiles.entries()) {
    const normal = item(normals, id);
    const middle = mean(tile.corners);
    const start = sub(middle, scale(normal, 1e-4));
    const reach = Math.min(best?.mm ?? Infinity, distance(min, max));
    let nearest = Infinity;
    let last = "";

    for (
      let depth = 0;
      depth <= reach + cell && nearest === Infinity;
      depth += cell / 2
    ) {
      const here = sub(start, scale(normal, depth));
      const key = `${Math.floor(here[0] / cell)}:${Math.floor(here[1] / cell)}:${Math.floor(here[2] / cell)}`;

      for (const other of key === last ? [] : (grid.get(key) ?? [])) {
        if (other !== id && dot(item(normals, other), normal) < -0.3) {
          const share = segmentHits(
            start,
            sub(start, normal),
            item(tiles, other).corners
          );

          nearest = Math.min(nearest, share ?? Infinity);
        }
      }

      last = key;
    }

    if (nearest < (best?.mm ?? Infinity)) {
      best = { mm: nearest, at: middle };
    }
  }

  return best === undefined
    ? null
    : { mm: round(best.mm), at: roundVec(best.at) };
};

const symmetryOf = (cage: typeof Cage.Type, mirror: boolean) => {
  if (mirror) {
    return "The mirror is on, so both halves match.";
  }

  const cell = 0.5;

  const names = new Set(
    cage.positions.map((point) =>
      point.map((value) => Math.round(value / cell)).join(":")
    )
  );

  const lonely = cage.positions.filter(
    ([x, y, z]) =>
      !names.has([-x, y, z].map((value) => Math.round(value / cell)).join(":"))
  );

  const [first] = lonely;

  return first === undefined
    ? "Every point has a twin across the middle."
    : `${lonely.length} of ${cage.positions.length} points have no twin across the middle, for example (${roundVec(first).join(", ")}).`;
};

const flippedFaces = (topology: Topology) => {
  const { cage } = topology;

  return topology.edges.flatMap(([a, b], edge) => {
    const beside = item(topology.edgeFaces, edge);

    const forward = beside.filter((id) => {
      const face = item(cage.faces, id);

      return item(face, (face.indexOf(a) + 1) % face.length) === b;
    }).length;

    const [first] = beside;

    return beside.length === 2 && forward !== 1 && first !== undefined
      ? [first]
      : [];
  });
};

const cornersKey = (cage: typeof Cage.Type, face: readonly number[]) =>
  face
    .map((vertex) =>
      positionOf(cage, vertex)
        .map((value) => Math.round(value * 1e4))
        .join(":")
    )
    .toSorted()
    .join("|");

const doubledFaces = (cage: typeof Cage.Type) => {
  const met = new Set<string>();

  return cage.faces.flatMap((face, id) => {
    const key = cornersKey(cage, face);
    const again = met.has(key);

    met.add(key);

    return again ? [id] : [];
  });
};

const flatFaces = (cage: typeof Cage.Type) =>
  cage.faces.flatMap((face, id) => {
    const points = facePoints(cage, id);
    const { min, max } = boundsOf(points);
    const size = distance(min, max);

    return Math.hypot(...newell(points)) <= size * size * 1e-6 ||
      new Set(face).size < face.length
      ? [id]
      : [];
  });

const foldedEdges = (topology: Topology) =>
  topology.edges.flatMap((_, edge) => {
    const [one, two] = item(topology.edgeFaces, edge);

    return one !== undefined &&
      two !== undefined &&
      item(topology.edgeFaces, edge).length === 2 &&
      dot(faceNormal(topology.cage, one), faceNormal(topology.cage, two)) <
        -0.9999
      ? [edge]
      : [];
  });

const insideOutShells = (topology: Topology) => {
  const { cage } = topology;
  const shellOf = new Map<number, number>();
  const inverted: number[] = [];

  for (const start of cage.faces.keys()) {
    if (!shellOf.has(start)) {
      const faces = [start];
      let open = false;
      let volume = 0;

      shellOf.set(start, start);

      for (const face of faces) {
        const [first, ...others] = facePoints(cage, face);

        for (const [place, point] of others.slice(0, -1).entries()) {
          volume += dot(
            first ?? [0, 0, 0],
            cross(point, item(others, place + 1))
          );
        }

        for (const edge of item(topology.faceEdges, face)) {
          const beside = item(topology.edgeFaces, edge);

          open ||= beside.length === 1;

          for (const next of beside) {
            if (!shellOf.has(next)) {
              shellOf.set(next, start);
              faces.push(next);
            }
          }
        }
      }

      if (!open && volume < 0) {
        inverted.push(...faces);
      }
    }
  }

  return inverted;
};

const some = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

export interface Checked {
  readonly report: typeof CheckReport.Type;
  readonly tint: Tint;
}

export const checkCage = (
  cage: typeof Cage.Type,
  surface: typeof Cage.Type,
  mirror: boolean,
  features: readonly (typeof Feature.Type)[]
): Checked => {
  const topology = topologyOf(cage);
  const middle = (face: number) => roundVec(faceMiddle(topology, face));

  const odd = cage.faces.flatMap((face, id) =>
    face.length === 4 ? [] : [{ id, sides: face.length }]
  );

  const poles = cage.positions.flatMap((_, vertex) => {
    const edges = isPole(topology, vertex, mirror);

    return edges === 0 ? [] : [{ vertex, edges }];
  });

  const bad = topology.edges.flatMap((_, edge) =>
    item(topology.edgeFaces, edge).length > 2 ? [edge] : []
  );

  const whole = mirror ? topologyOf(mirrored(cage)) : topology;
  const own = (id: number) => id < cage.faces.length;
  const outside = [...new Set(insideOutShells(whole).filter(own))];

  const flipped =
    outside.length > 0 ? outside : [...new Set(flippedFaces(topology))];

  const doubled = doubledFaces(cage);
  const flat = flatFaces(cage);
  const folded = foldedEdges(topology);

  const walls = mirror
    ? cage.faces.flatMap((face, id) =>
        face.every((vertex) => onCentre(positionOf(cage, vertex))) ? [id] : []
      )
    : [];

  const open = borders(topology, mirror);
  const crossings = crossingsOf(surface);
  const counts = countsOf(cage);
  const heavy = poles.filter(({ edges }) => edges > 5);

  const problems = [
    ...(odd.length > 0
      ? [some(odd.length, "face isn't a quad", "faces aren't quads")]
      : []),
    ...(heavy.length > 0
      ? [
          some(
            heavy.length,
            "point joins 6 or more edges",
            "points join 6 or more edges"
          ),
        ]
      : []),
    ...(bad.length > 0
      ? [
          some(
            bad.length,
            "edge joins 3 or more faces",
            "edges join 3 or more faces"
          ),
        ]
      : []),
    ...(flipped.length > 0
      ? [some(flipped.length, "face looks inside out", "faces look inside out")]
      : []),
    ...(doubled.length > 0
      ? [
          some(
            doubled.length,
            "face lies exactly on another",
            "faces lie exactly on others"
          ),
        ]
      : []),
    ...(flat.length > 0
      ? [some(flat.length, "face has no area", "faces have no area")]
      : []),
    ...(folded.length > 0
      ? [
          some(
            folded.length,
            "edge is folded flat, with one face lying on the next",
            "edges are folded flat, with one face lying on the next"
          ),
        ]
      : []),
    ...(walls.length > 0
      ? [
          some(
            walls.length,
            "face is a wall on the middle line",
            "faces are walls on the middle line"
          ),
        ]
      : []),
    ...(crossings.length > 0 ? ["the surface passes through itself"] : []),
  ];

  return {
    report: {
      counts,
      notQuads: odd
        .slice(0, REPORT_LIMIT)
        .map(({ id, sides }) => ({ sides, at: middle(id) })),
      poles: poles.map(({ vertex, edges }) => ({
        edges,
        at: roundVec(positionOf(cage, vertex)),
      })),
      openBorders: open.map((group) => ({
        edges: group.length,
        middle: roundVec(
          mean(
            group.flatMap((edge) =>
              item(topology.edges, edge).map((v) => positionOf(cage, v))
            )
          )
        ),
      })),
      badEdges: bad
        .slice(0, REPORT_LIMIT)
        .map((edge) =>
          roundVec(
            mean(item(topology.edges, edge).map((v) => positionOf(cage, v)))
          )
        ),
      flippedFaces: flipped.slice(0, REPORT_LIMIT).map(middle),
      uselessFaces: [...new Set([...doubled, ...flat, ...walls])]
        .slice(0, REPORT_LIMIT)
        .map(middle),
      rings: features.map((feature) => ringsRound(topology, feature, mirror)),
      symmetry: symmetryOf(cage, mirror),
      crossings: crossings.map((spot) => ({ at: roundVec(spot) })),
      thinnest: thinnestOf(surface),
      verdict:
        problems.length === 0
          ? `Clean: ${counts.quads} quads and nothing else, ${some(poles.length, "pole", "poles")}, ${some(open.length, "open border", "open borders")}.`
          : `Needs work: ${problems.join("; ")}.`,
    },
    tint: {
      vertices: new Map(
        poles.map(({ vertex, edges }) => [
          vertex,
          poleColours.get(edges) ?? manyColour,
        ])
      ),
      faces: new Map(
        [
          ...odd.map(({ id }) => id),
          ...flipped,
          ...doubled,
          ...flat,
          ...walls,
        ].map((id) => [id, badColour])
      ),
    },
  };
};
