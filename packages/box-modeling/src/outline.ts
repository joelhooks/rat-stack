import { Schema } from "effect";

import { isBoundary, positionOf, topologyOf, triangles } from "./cage.js";
import type { Cage } from "./cage.js";
import { layDepth, blankCanvas } from "./canvas.js";
import { isIgnored, isSubject, toPixel } from "./plate.js";
import type { Plate } from "./plate.js";
import { Point } from "./select.js";
import { item, round } from "./vector.js";
import type { Vec3 } from "./vector.js";
import { cameraOf, PlateView } from "./view.js";
import type { View } from "./view.js";

export interface Frame {
  readonly left: number;
  readonly top: number;
  readonly mmPerCell: number;
  readonly width: number;
  readonly height: number;
}

export const toCell = (
  { left, top, mmPerCell }: Frame,
  across: number,
  up: number
): readonly [number, number] => [
  (across - left) / mmPerCell,
  (top - up) / mmPerCell,
];

export const toWorld = (
  { left, top, mmPerCell }: Frame,
  x: number,
  y: number
): readonly [number, number] => [left + x * mmPerCell, top - y * mmPerCell];

export const projectTo = (view: typeof View.Type, frame: Frame) => {
  const camera = cameraOf(view);

  return (point: Vec3): Vec3 => {
    const [across, up, depth] = camera.project(point);
    const [x, y] = toCell(frame, across, up);

    return [x, y, depth];
  };
};

export const cellsOf = (
  cage: typeof Cage.Type,
  view: typeof View.Type,
  frame: Frame
) => {
  const canvas = blankCanvas(frame.width, frame.height, [0, 0, 0]);
  const project = projectTo(view, frame);
  const points = cage.positions.map(project);

  for (const { corners } of triangles(cage)) {
    layDepth(canvas, [
      item(points, corners[0]),
      item(points, corners[1]),
      item(points, corners[2]),
    ]);
  }

  return Uint8Array.from(canvas.depth, (depth) =>
    Number.isFinite(depth) ? 1 : 0
  );
};

export const plateCells = (plate: Plate, frame: Frame) => {
  const cells = new Uint8Array(frame.width * frame.height);

  for (let y = 0; y < frame.height; y += 1) {
    for (let x = 0; x < frame.width; x += 1) {
      const [px, py] = toPixel(plate, ...toWorld(frame, x, y));

      cells[y * frame.width + x] = isSubject(plate, px, py) ? 1 : 0;
    }
  }

  return cells;
};

export const rimOf = (cells: Uint8Array, { width, height }: Frame) => {
  const rim: number[] = [];

  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const place = y * width + x;

      if (
        cells[place] === 1 &&
        (cells[place - 1] === 0 ||
          cells[place + 1] === 0 ||
          cells[place - width] === 0 ||
          cells[place + width] === 0)
      ) {
        rim.push(place);
      }
    }
  }

  return rim;
};

const FAR = 1e12;

const sweep = (values: Float64Array) => {
  const size = values.length;
  const result = new Float64Array(size);
  const source = new Int32Array(size);
  const hulls = new Int32Array(size);
  const starts = new Float64Array(size + 1);
  let last = 0;

  starts[0] = -Infinity;
  starts[1] = Infinity;

  const meet = (a: number, b: number) =>
    (item(values, b) + b * b - item(values, a) - a * a) / (2 * b - 2 * a);

  for (let place = 1; place < size; place += 1) {
    let start = meet(item(hulls, last), place);

    while (start <= item(starts, last)) {
      last -= 1;
      start = meet(item(hulls, last), place);
    }

    last += 1;
    hulls[last] = place;
    starts[last] = start;
    starts[last + 1] = Infinity;
  }

  last = 0;

  for (let place = 0; place < size; place += 1) {
    while (item(starts, last + 1) < place) {
      last += 1;
    }

    const from = item(hulls, last);

    result[place] = (place - from) ** 2 + item(values, from);
    source[place] = from;
  }

  return { result, source };
};

export const nearestRim = (rim: readonly number[], frame: Frame) => {
  const { width, height } = frame;
  const seeds = new Uint8Array(width * height);

  for (const place of rim) {
    seeds[place] = 1;
  }

  const gaps = new Float64Array(width * height);
  const rows = new Int32Array(width * height);

  for (let x = 0; x < width; x += 1) {
    const column = Float64Array.from({ length: height }, (_, y) =>
      seeds[y * width + x] === 1 ? 0 : FAR
    );

    const { result, source } = sweep(column);

    for (let y = 0; y < height; y += 1) {
      gaps[y * width + x] = item(result, y);
      rows[y * width + x] = item(source, y);
    }
  }

  const nearest = new Int32Array(width * height);

  for (let y = 0; y < height; y += 1) {
    const { source } = sweep(gaps.slice(y * width, (y + 1) * width));

    for (let x = 0; x < width; x += 1) {
      const column = item(source, x);

      nearest[y * width + x] = item(rows, y * width + column) * width + column;
    }
  }

  return { nearest };
};

const Spot = Schema.Struct({
  mm: Schema.Finite,
  side: Schema.Literals(["sticks out", "falls short"]),
  at: Schema.String,
});

export const OutlineGap = Schema.Struct({
  view: PlateView,
  form: Schema.Literals(["cage", "smooth"]),
  meanMm: Schema.Finite,
  overlapPercent: Schema.Finite,
  worst: Schema.Array(Spot),
  missing: Schema.Struct({
    meanMm: Schema.Finite,
    worst: Schema.Array(
      Schema.Struct({ mm: Schema.Finite, at: Schema.String })
    ),
  }).annotate({
    description:
      "Measured the other way, from the picture's outline to the model's. This is where a part the model lacks shows up.",
  }),
}).annotate({
  description:
    "How far the model's outline sits from the picture's, in millimetres, and where it is worst.",
});

const readingOn = (axis: Vec3, value: number) => {
  const index = axis.findIndex((part) => part !== 0);

  return `${item(["x", "y", "z"], index)} ${round(value * item(axis, index))}`;
};

const labelSpot = (view: typeof View.Type, across: number, up: number) => {
  const { right, up: above } = cameraOf(view);

  return `${readingOn(right, across)}, ${readingOn(above, up)}`;
};

const openingCells = (
  cage: typeof Cage.Type,
  view: typeof View.Type,
  frame: Frame
) => {
  const cells = new Uint8Array(frame.width * frame.height);
  const topology = topologyOf(cage);
  const project = projectTo(view, frame);

  const mark = (x: number, y: number) => {
    for (let dy = -2; dy <= 2; dy += 1) {
      for (let dx = -2; dx <= 2; dx += 1) {
        const column = x + dx;
        const row = y + dy;

        if (
          column >= 0 &&
          row >= 0 &&
          column < frame.width &&
          row < frame.height
        ) {
          cells[row * frame.width + column] = 1;
        }
      }
    }
  };

  for (const [edge, [a, b]] of topology.edges.entries()) {
    if (isBoundary(topology, edge)) {
      const from = project(positionOf(cage, a));
      const to = project(positionOf(cage, b));

      const steps = Math.ceil(
        Math.max(Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1]), 1)
      );

      for (let step = 0; step <= steps; step += 1) {
        mark(
          Math.round(from[0] + ((to[0] - from[0]) * step) / steps),
          Math.round(from[1] + ((to[1] - from[1]) * step) / steps)
        );
      }
    }
  }

  return cells;
};

export const Trust = Schema.Struct({
  axis: Schema.Literals(["x", "y", "z"]),
  view: PlateView,
  min: Schema.optionalKey(Point),
  max: Schema.optionalKey(Point),
}).annotate({
  description:
    "Where the pictures disagree, this view wins on this axis, everywhere or only inside a box. A later rule beats an earlier one. The other views' outlines stop counting on that axis there.",
});

const letters = ["x", "y", "z"] as const;

export const ownerOf = (
  trust: readonly (typeof Trust.Type)[],
  axis: "x" | "y" | "z",
  known: typeof Point.Type,
  asking?: typeof PlateView.Type
) =>
  trust.findLast(
    (rule) =>
      rule.axis === axis &&
      letters.every((letter) => {
        const value = known[letter];
        const low = rule.min?.[letter];
        const high = rule.max?.[letter];

        return value === undefined
          ? (low === undefined && high === undefined) || rule.view === asking
          : value >= (low ?? -Infinity) && value <= (high ?? Infinity);
      })
  )?.view;

const WORST = 3;

const nameOf = (axis: Vec3) =>
  item(
    letters,
    axis.findIndex((part) => part !== 0)
  );

const signOf = (axis: Vec3) => (axis.some((part) => part < 0) ? -1 : 1);

export const measureOutline = (
  plate: Plate,
  cage: typeof Cage.Type,
  form: "cage" | "smooth",
  frame: Frame,
  trust: readonly (typeof Trust.Type)[]
): typeof OutlineGap.Type | undefined => {
  const mine = cellsOf(cage, plate.view, frame);
  const theirs = plateCells(plate, frame);
  const pictured = rimOf(theirs, frame);

  if (pictured.length === 0) {
    return undefined;
  }

  const { nearest } = nearestRim(pictured, frame);
  const { right, up } = cameraOf(plate.view);

  const countedGap = (place: number, goals: Int32Array) => {
    const x = place % frame.width;
    const y = Math.floor(place / frame.width);
    const goal = item(goals, place);
    const [across, height] = toWorld(frame, x, y);

    const known: typeof Point.Type = {
      [nameOf(right)]: across * signOf(right),
      [nameOf(up)]: height * signOf(up),
    };

    const counts = (axis: Vec3) => {
      const owner = ownerOf(trust, nameOf(axis), known, plate.view);

      return owner === undefined || owner === plate.view ? 1 : 0;
    };

    const [sideways, upward] = [counts(right), counts(up)];

    return sideways + upward === 0
      ? undefined
      : Math.hypot(
          ((goal % frame.width) - x) * sideways,
          (Math.floor(goal / frame.width) - y) * upward
        );
  };

  const openings = openingCells(cage, plate.view, frame);

  const seen = (place: number) => {
    const [px, py] = toPixel(
      plate,
      ...toWorld(frame, place % frame.width, Math.floor(place / frame.width))
    );

    return !isIgnored(plate, px, py);
  };

  const own = rimOf(mine, frame);
  const counted = own.filter((place) => openings[place] !== 1 && seen(place));

  if (counted.length === 0) {
    return undefined;
  }

  const ranked = (places: readonly number[], goals: Int32Array) =>
    places
      .flatMap((place) => {
        const gap = countedGap(place, goals);

        return gap === undefined
          ? []
          : [
              {
                place,
                x: place % frame.width,
                y: Math.floor(place / frame.width),
                gap,
              },
            ];
      })
      .toSorted((a, b) => b.gap - a.gap);

  type Ranked = ReturnType<typeof ranked>;

  const apart = Math.max(frame.width, frame.height) / 8;

  const worstOf = (all: Ranked) => {
    const kept: Ranked[number][] = [];

    for (const spot of all) {
      if (
        kept.length < WORST &&
        kept.every(({ x, y }) => Math.hypot(x - spot.x, y - spot.y) > apart)
      ) {
        kept.push(spot);
      }
    }

    return kept;
  };

  const meanOf = (all: Ranked) => {
    let total = 0;

    for (const { gap } of all) {
      total += gap;
    }

    return round((total / Math.max(1, all.length)) * frame.mmPerCell);
  };

  const spots = ranked(counted, nearest);

  if (spots.length === 0) {
    return undefined;
  }

  const absent = ranked(pictured.filter(seen), nearestRim(own, frame).nearest);

  let both = 0;
  let either = 0;

  for (const [place, value] of mine.entries()) {
    const [px, py] = toPixel(
      plate,
      ...toWorld(frame, place % frame.width, Math.floor(place / frame.width))
    );

    if (!isIgnored(plate, px, py)) {
      both += value === 1 && theirs[place] === 1 ? 1 : 0;
      either += value === 1 || theirs[place] === 1 ? 1 : 0;
    }
  }

  return {
    view: plate.view,
    form,
    meanMm: meanOf(spots),
    overlapPercent: round((both / Math.max(1, either)) * 100),
    worst: worstOf(spots).map(({ x, y, gap, place }) => ({
      mm: round(gap * frame.mmPerCell),
      side: theirs[place] === 1 ? "falls short" : "sticks out",
      at: labelSpot(plate.view, ...toWorld(frame, x, y)),
    })),
    missing: {
      meanMm: meanOf(absent),
      worst: worstOf(absent).map(({ x, y, gap }) => ({
        mm: round(gap * frame.mmPerCell),
        at: labelSpot(plate.view, ...toWorld(frame, x, y)),
      })),
    },
  };
};
