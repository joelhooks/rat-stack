import { Match, Schema } from "effect";

import { onCentre } from "./cage.js";
import type { Cage } from "./cage.js";
import { item, unit } from "./vector.js";
import type { Vec3 } from "./vector.js";

const Segments = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 32 })
);

const Size = Schema.Finite.check(Schema.isGreaterThan(0));

export const Primitive = Schema.TaggedUnion({
  Box: {
    size: Schema.Struct({ x: Size, y: Size, z: Size }),
    segments: Schema.optionalKey(
      Schema.Struct({ x: Segments, y: Segments, z: Segments })
    ),
  },
  Ball: {
    size: Schema.Struct({ x: Size, y: Size, z: Size }),
    segments: Schema.optionalKey(Segments),
  },
  Tube: {
    along: Schema.Literals(["x", "y", "z"]),
    radius: Size,
    length: Size,
    sides: Schema.Int.check(Schema.isBetween({ minimum: 4, maximum: 64 })),
    segments: Schema.optionalKey(Segments),
  },
  Sheet: {
    facing: Schema.Literals(["x", "y", "z"]),
    width: Size,
    height: Size,
    across: Schema.optionalKey(Segments),
    down: Schema.optionalKey(Segments),
  },
}).annotate({
  description:
    "Box, Ball (a rounded box, all quads), Tube (open at both ends) or Sheet. Sizes are the whole shape in millimetres, both halves when the mirror is on.",
});

const weave = (
  quads: readonly (readonly [Vec3, Vec3, Vec3, Vec3])[]
): typeof Cage.Type => {
  const names = new Map<string, number>();
  const positions: Vec3[] = [];

  const faces = quads.map((quad) =>
    quad.map((point) => {
      const key = point.map((value) => value.toFixed(6)).join(":");
      const known = names.get(key);

      if (known !== undefined) {
        return known;
      }

      names.set(key, positions.length);
      positions.push(point);

      return positions.length - 1;
    })
  );

  return { positions, faces };
};

const range = (count: number) => Array.from({ length: count }, (_, i) => i);

const wall = (
  across: number,
  down: number,
  place: (u: number, v: number) => Vec3
) =>
  range(across).flatMap((i) =>
    range(down).map((j) => {
      const corner = (du: number, dv: number) =>
        place(((i + du) / across) * 2 - 1, ((j + dv) / down) * 2 - 1);

      return [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)] as const;
    })
  );

const boxOf = (x: number, y: number, z: number) =>
  weave([
    ...wall(x, z, (u, v) => [u, -1, v]),
    ...wall(x, z, (u, v) => [-u, 1, v]),
    ...wall(y, z, (u, v) => [1, u, v]),
    ...wall(y, z, (u, v) => [-1, -u, v]),
    ...wall(x, y, (u, v) => [u, v, 1]),
    ...wall(x, y, (u, v) => [u, -v, -1]),
  ]);

const turnTo = {
  x: ([a, b, c]: Vec3): Vec3 => [c, a, b],
  y: ([a, b, c]: Vec3): Vec3 => [a, c, -b],
  z: (point: Vec3): Vec3 => point,
} as const;

const tubeOf = (sides: number, segments: number) => {
  const point = (side: number, step: number): Vec3 => {
    const angle = (side / sides) * 2 * Math.PI + Math.PI / 2;

    return [Math.cos(angle) / 2, Math.sin(angle) / 2, step / segments - 0.5];
  };

  return weave(
    range(sides).flatMap((side) =>
      range(segments).map(
        (step) =>
          [
            point(side, step),
            point(side + 1, step),
            point(side + 1, step + 1),
            point(side, step + 1),
          ] as const
      )
    )
  );
};

const sheetOf = (across: number, down: number) => {
  const point = (i: number, j: number): Vec3 => [
    i / across - 0.5,
    j / down - 0.5,
    0,
  ];

  return weave(
    range(across).flatMap((i) =>
      range(down).map(
        (j) =>
          [
            point(i, j),
            point(i + 1, j),
            point(i + 1, j + 1),
            point(i, j + 1),
          ] as const
      )
    )
  );
};

const stretch = (
  cage: typeof Cage.Type,
  place: (point: Vec3) => Vec3
): typeof Cage.Type => ({
  ...cage,
  positions: cage.positions.map((point) => {
    const [x, y, z] = place(point);

    return [x + 0, y + 0, z + 0];
  }),
});

export const build = (primitive: typeof Primitive.Type): typeof Cage.Type =>
  Match.valueTags(primitive, {
    Box: ({ size, segments = { x: 2, y: 2, z: 2 } }) =>
      stretch(boxOf(segments.x, segments.y, segments.z), ([x, y, z]) => [
        (x * size.x) / 2,
        (y * size.y) / 2,
        (z * size.z) / 2,
      ]),
    Ball: ({ size, segments = 2 }) =>
      stretch(boxOf(segments, segments, segments), (point) => {
        const [x, y, z] = unit(point);

        return [(x * size.x) / 2, (y * size.y) / 2, (z * size.z) / 2];
      }),
    Tube: ({ along, radius, length, sides, segments = 1 }) =>
      stretch(tubeOf(sides, segments), ([x, y, z]) =>
        turnTo[along]([x * radius * 2, y * radius * 2, z * length])
      ),
    Sheet: ({ facing, width, height, across = 1, down = 1 }) =>
      stretch(sheetOf(across, down), ([x, y, z]) =>
        turnTo[facing]([x * width, y * height, z])
      ),
  });

export const halfOf = (
  cage: typeof Cage.Type
): typeof Cage.Type | undefined => {
  const crosses = cage.faces.some((face) => {
    const sides = face.map((vertex) => item(cage.positions, vertex));

    return (
      sides.some((point) => !onCentre(point) && point[0] > 0) &&
      sides.some((point) => !onCentre(point) && point[0] < 0)
    );
  });

  if (crosses) {
    return undefined;
  }

  return {
    positions: cage.positions.map((point) =>
      onCentre(point) ? [0, point[1], point[2]] : point
    ),
    faces: cage.faces.filter((face) =>
      face.some((vertex) => {
        const point = item(cage.positions, vertex);

        return !onCentre(point) && point[0] > 0;
      })
    ),
  };
};

export const joinCages = (
  one: typeof Cage.Type,
  two: typeof Cage.Type
): typeof Cage.Type => ({
  positions: [...one.positions, ...two.positions],
  faces: [
    ...one.faces,
    ...two.faces.map((face) =>
      face.map((vertex) => vertex + one.positions.length)
    ),
  ],
});
