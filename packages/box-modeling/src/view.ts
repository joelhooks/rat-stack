import { Schema } from "effect";

import { dot, unit } from "./vector.js";
import type { Vec3 } from "./vector.js";

export const PlateView = Schema.Literals([
  "front",
  "back",
  "left",
  "right",
  "top",
  "bottom",
]);

export const View = Schema.Literals([
  ...PlateView.literals,
  "three_quarter",
  "back_quarter",
  "below",
]).annotate({
  description:
    "front looks from -Y; left looks at the subject's own left side, from +X; top looks down with the front at the bottom of the picture; below stands in front, low down, and looks up at 35 degrees.",
});

export interface Camera {
  readonly right: Vec3;
  readonly up: Vec3;
  readonly forward: Vec3;
  readonly project: (point: Vec3) => Vec3;
  readonly sees: readonly [boolean, boolean, boolean];
}

const camera = (right: Vec3, up: Vec3, forward: Vec3): Camera => ({
  right,
  up,
  forward,
  project: (point) => [dot(point, right), dot(point, up), dot(point, forward)],
  sees: [
    Math.abs(forward[0]) < 1,
    Math.abs(forward[1]) < 1,
    Math.abs(forward[2]) < 1,
  ],
});

const slant = Math.SQRT1_2;

const low = Math.sin((35 * Math.PI) / 180);

const high = Math.cos((35 * Math.PI) / 180);

const cameras = {
  front: camera([1, 0, 0], [0, 0, 1], [0, 1, 0]),
  back: camera([-1, 0, 0], [0, 0, 1], [0, -1, 0]),
  left: camera([0, 1, 0], [0, 0, 1], [-1, 0, 0]),
  right: camera([0, -1, 0], [0, 0, 1], [1, 0, 0]),
  top: camera([1, 0, 0], [0, 1, 0], [0, 0, -1]),
  bottom: camera([1, 0, 0], [0, -1, 0], [0, 0, 1]),
  three_quarter: camera(
    [slant, slant, 0],
    unit([-0.25, 0.25, 0.935]),
    unit([-0.661, 0.661, -0.3535])
  ),
  below: camera([1, 0, 0], [0, -low, high], [0, high, low]),
  back_quarter: camera(
    [-slant, slant, 0],
    unit([-0.25, -0.25, 0.935]),
    unit([-0.661, -0.661, -0.3535])
  ),
} as const satisfies Record<typeof View.Type, Camera>;

export const cameraOf = (view: typeof View.Type): Camera => cameras[view];

const axisName = (axis: Vec3) => {
  const index = axis.findIndex((value) => Math.abs(value) > 0.99);

  return index === -1 ? "" : (["X", "Y", "Z"][index] ?? "");
};

export const axisNames = (
  view: typeof View.Type
): readonly [string, string] => {
  const { right, up } = cameraOf(view);

  return [axisName(right), axisName(up)];
};
