import { Schema } from "effect";

export const Vector = Schema.Tuple([
  Schema.Finite,
  Schema.Finite,
  Schema.Finite,
]);

export type Vec3 = typeof Vector.Type;

export const item = <A>(list: ArrayLike<A>, index: number): A => {
  const value = list[index];

  if (value === undefined) {
    throw new RangeError(`No item ${index} in a list of ${list.length}.`);
  }

  return value;
};

export const add = (a: Vec3, b: Vec3): Vec3 => [
  a[0] + b[0],
  a[1] + b[1],
  a[2] + b[2],
];

export const sub = (a: Vec3, b: Vec3): Vec3 => [
  a[0] - b[0],
  a[1] - b[1],
  a[2] - b[2],
];

export const scale = (a: Vec3, by: number): Vec3 => [
  a[0] * by,
  a[1] * by,
  a[2] * by,
];

export const dot = (a: Vec3, b: Vec3) =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

export const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

export const distance = (a: Vec3, b: Vec3) => length(sub(a, b));

export const lerp = (a: Vec3, b: Vec3, t: number): Vec3 =>
  add(a, scale(sub(b, a), t));

export const unit = (a: Vec3): Vec3 => {
  const size = length(a);

  return size === 0 ? [0, 0, 0] : scale(a, 1 / size);
};

export const mean = (points: readonly Vec3[]): Vec3 => {
  let total: Vec3 = [0, 0, 0];

  for (const point of points) {
    total = add(total, point);
  }

  return scale(total, points.length === 0 ? 0 : 1 / points.length);
};

export const mirrorX = (a: Vec3): Vec3 => [-a[0], a[1], a[2]];

export const turn = (point: Vec3, axis: Vec3, degrees: number): Vec3 => {
  const radians = (degrees * Math.PI) / 180;
  const direction = unit(axis);

  const along = scale(
    direction,
    dot(direction, point) * (1 - Math.cos(radians))
  );

  return add(
    add(scale(point, Math.cos(radians)), along),
    scale(cross(direction, point), Math.sin(radians))
  );
};

export interface Bounds {
  readonly min: Vec3;
  readonly max: Vec3;
}

export const boundsOf = (points: readonly Vec3[]): Bounds => {
  const [first = [0, 0, 0]] = points;
  const min: [number, number, number] = [...first];
  const max: [number, number, number] = [...first];

  for (const point of points) {
    for (const axis of [0, 1, 2] as const) {
      min[axis] = Math.min(min[axis], point[axis]);
      max[axis] = Math.max(max[axis], point[axis]);
    }
  }

  return { min, max };
};

export const round = (value: number) => {
  const rounded = Math.round(value * 100) / 100;

  return rounded === 0 ? 0 : rounded;
};

export const fine = (value: number) => {
  const rounded = Math.round(value * 1e4) / 1e4;

  return rounded === 0 ? 0 : rounded;
};

export const roundVec = (a: Vec3): Vec3 => [
  round(a[0]),
  round(a[1]),
  round(a[2]),
];
