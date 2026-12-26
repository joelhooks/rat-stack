import { Schema } from "effect";
import { convertIndexedToRgb } from "fast-png";
import type { DecodedPng } from "fast-png";

import type { Colour } from "./canvas.js";
import { item } from "./vector.js";
import type { Vec3 } from "./vector.js";
import { cameraOf, PlateView } from "./view.js";

export const Pixel = Schema.Tuple([Schema.Finite, Schema.Finite]);

export const PlateInput = Schema.Struct({
  view: PlateView,
  file: Schema.String.annotate({
    description: "A PNG in the host's pictures folder. A name, not a path.",
  }),
  origin: Pixel.annotate({
    description:
      "The pixel, from the picture's top left, where the world's 0, 0, 0 lands.",
  }),
  mmPerPixel: Schema.Finite.check(Schema.isGreaterThan(0)),
  ignore: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ from: Pixel, to: Pixel }).annotate({
        description: "Two opposite corners, in the picture's pixels.",
      })
    ).annotate({
      description:
        "Parts of the picture you aren't modelling, such as ears or a neck. Outline gaps skip them.",
    })
  ),
  tolerance: Schema.optionalKey(
    Schema.Finite.check(
      Schema.isBetween({ minimum: 1, maximum: 200 })
    ).annotate({
      description:
        "How different from the background a pixel must be to count as the subject. Colour counts for more than brightness, so a soft glow or shadow isn't mistaken for the subject. Default 9.",
    })
  ),
  marks: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: Schema.String, pixel: Pixel })).annotate(
      {
        description:
          "Where this view itself shows each named spot, in its own pixels.",
      }
    )
  ),
});

export interface Raster {
  readonly width: number;
  readonly height: number;
  readonly channels: number;
  readonly depth: number;
  readonly data: ArrayLike<number>;
}

type PlateSettings = typeof PlateInput.Type;

export interface Plate extends PlateSettings {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
  readonly subject: Mask;
}

export interface Mask {
  readonly width: number;
  readonly height: number;
  readonly cells: Uint8Array;
}

export const readable = (image: DecodedPng): Raster => {
  const { palette, width, height } = image;

  return palette === undefined
    ? image
    : {
        width,
        height,
        channels: palette[0]?.length ?? 3,
        depth: 8,
        data: convertIndexedToRgb(image),
      };
};

export const toRgb = ({ width, height, channels, depth, data }: Raster) => {
  const shift = depth === 16 ? 257 : 1;
  const pixels = new Uint8Array(width * height * 3);
  const grey = channels < 3;

  for (let pixel = 0; pixel < width * height; pixel += 1) {
    for (const channel of [0, 1, 2]) {
      pixels[pixel * 3 + channel] =
        item(data, pixel * channels + (grey ? 0 : channel)) / shift;
    }
  }

  return pixels;
};

const MASK_LONGEST = 512;

const BRIGHTNESS_SHARE = 0.35;

const TOLERANCE = 9;

const shrink = (pixels: Uint8Array, width: number, height: number) => {
  const step = Math.max(1, Math.ceil(Math.max(width, height) / MASK_LONGEST));
  const across = Math.floor(width / step);
  const down = Math.floor(height / step);
  const small = new Float64Array(across * down * 3);

  for (let y = 0; y < down; y += 1) {
    for (let x = 0; x < across; x += 1) {
      for (const channel of [0, 1, 2]) {
        let total = 0;

        for (let dy = 0; dy < step; dy += 1) {
          for (let dx = 0; dx < step; dx += 1) {
            total += item(
              pixels,
              ((y * step + dy) * width + x * step + dx) * 3 + channel
            );
          }
        }

        small[(y * across + x) * 3 + channel] = total / (step * step);
      }
    }
  }

  return { step, across, down, small };
};

const terms = (x: number, y: number) => [1, x, y, x * x, x * y, y * y];

const solve = (matrix: number[][], values: number[]) => {
  const size = values.length;
  const rows = matrix.map((row, index) => [...row, item(values, index)]);

  for (let pivot = 0; pivot < size; pivot += 1) {
    const best = rows
      .map((row, index) => ({ index, size: Math.abs(item(row, pivot)) }))
      .slice(pivot)
      .toSorted((a, b) => b.size - a.size);

    const chosen = item(best, 0).index;
    const held = item(rows, pivot);

    rows[pivot] = item(rows, chosen);
    rows[chosen] = held;
    const lead = item(rows, pivot);
    const top = item(lead, pivot);

    for (let row = 0; row < size; row += 1) {
      if (row !== pivot && Math.abs(top) > 1e-12) {
        const share = item(item(rows, row), pivot) / top;

        rows[row] = item(rows, row).map(
          (value, column) => value - share * item(lead, column)
        );
      }
    }
  }

  return rows.map((row, index) => {
    const top = item(row, index);

    return Math.abs(top) > 1e-12 ? item(row, size) / top : 0;
  });
};

const backdrop = (small: Float64Array, across: number, down: number) => {
  const rim = Math.max(2, Math.round(Math.min(across, down) * 0.02));
  const samples: { x: number; y: number; place: number }[] = [];

  for (let y = 0; y < down; y += 1) {
    for (let x = 0; x < across; x += 1) {
      if (y < rim || x < rim || x >= across - rim) {
        samples.push({ x: x / across, y: y / down, place: y * across + x });
      }
    }
  }

  const fitted = [0, 1, 2].map((channel) => {
    let used = samples;
    let weights: number[] = [];

    for (let pass = 0; pass < 4; pass += 1) {
      const matrix = Array.from({ length: 6 }, () =>
        Array.from({ length: 6 }, () => 0)
      );

      const values = Array.from({ length: 6 }, () => 0);

      for (const { x, y, place } of used) {
        const row = terms(x, y);
        const value = item(small, place * 3 + channel);

        for (let i = 0; i < 6; i += 1) {
          values[i] = item(values, i) + item(row, i) * value;

          for (let j = 0; j < 6; j += 1) {
            item(matrix, i)[j] =
              item(item(matrix, i), j) + item(row, i) * item(row, j);
          }
        }
      }

      weights = solve(matrix, values);
      const current = weights;

      const misses = samples.map((sample) => ({
        sample,
        miss: Math.abs(
          item(small, sample.place * 3 + channel) -
            terms(sample.x, sample.y).reduce(
              (total, term, index) => total + term * item(current, index),
              0
            )
        ),
      }));

      const typical =
        item(
          misses.map(({ miss }) => miss).toSorted((a, b) => a - b),
          Math.floor(misses.length / 2)
        ) + 1;

      used = misses.flatMap(({ sample, miss }) =>
        miss <= typical * 3 ? [sample] : []
      );
    }

    return weights;
  });

  return (x: number, y: number, channel: number) =>
    terms(x / across, y / down).reduce(
      (total, term, index) => total + term * item(item(fitted, channel), index),
      0
    );
};

const largestPiece = (cells: Uint8Array, across: number, down: number) => {
  const piece = new Int32Array(cells.length);
  let best = 0;
  let bestSize = 0;
  let label = 0;

  for (let start = 0; start < cells.length; start += 1) {
    if (cells[start] === 1 && piece[start] === 0) {
      label += 1;
      const queue = [start];

      piece[start] = label;

      for (const place of queue) {
        const x = place % across;
        const y = Math.floor(place / across);

        const beside = [
          x > 0 ? place - 1 : -1,
          x < across - 1 ? place + 1 : -1,
          y > 0 ? place - across : -1,
          y < down - 1 ? place + across : -1,
        ];

        for (const next of beside) {
          if (next >= 0 && cells[next] === 1 && piece[next] === 0) {
            piece[next] = label;
            queue.push(next);
          }
        }
      }

      if (queue.length > bestSize) {
        best = label;
        bestSize = queue.length;
      }
    }
  }

  return Uint8Array.from(piece, (value) =>
    value === best && best !== 0 ? 1 : 0
  );
};

const fillHoles = (cells: Uint8Array, across: number, down: number) => {
  const outside = new Uint8Array(cells.length);
  const queue: number[] = [];

  const push = (place: number) => {
    if (cells[place] === 0 && outside[place] === 0) {
      outside[place] = 1;
      queue.push(place);
    }
  };

  for (let x = 0; x < across; x += 1) {
    push(x);
    push((down - 1) * across + x);
  }

  for (let y = 0; y < down; y += 1) {
    push(y * across);
    push(y * across + across - 1);
  }

  for (const place of queue) {
    const x = place % across;

    if (x > 0) {
      push(place - 1);
    }

    if (x < across - 1) {
      push(place + 1);
    }

    if (place >= across) {
      push(place - across);
    }

    if (place + across < cells.length) {
      push(place + across);
    }
  }

  return outside.map((value) => 1 - value);
};

export const subjectOf = (
  pixels: Uint8Array,
  width: number,
  height: number,
  tolerance: number
): Mask => {
  const { across, down, small } = shrink(pixels, width, height);
  const behind = backdrop(small, across, down);
  const cells = new Uint8Array(across * down);

  for (let y = 0; y < down; y += 1) {
    for (let x = 0; x < across; x += 1) {
      const place = y * across + x;
      const red = item(small, place * 3) - behind(x, y, 0);
      const green = item(small, place * 3 + 1) - behind(x, y, 1);
      const blue = item(small, place * 3 + 2) - behind(x, y, 2);

      const gap = Math.hypot(
        ((red + green + blue) / 3) * BRIGHTNESS_SHARE,
        red - green,
        blue - green
      );

      cells[place] = gap > tolerance ? 1 : 0;
    }
  }

  return {
    width: across,
    height: down,
    cells: fillHoles(largestPiece(cells, across, down), across, down),
  };
};

export const preparePlate = (
  input: typeof PlateInput.Type,
  raster: Raster
): Plate => {
  const pixels = toRgb(raster);

  return {
    ...input,
    width: raster.width,
    height: raster.height,
    pixels,
    subject: subjectOf(
      pixels,
      raster.width,
      raster.height,
      input.tolerance ?? TOLERANCE
    ),
  };
};

export const toPixel = (
  { origin, mmPerPixel }: typeof PlateInput.Type,
  across: number,
  up: number
): readonly [number, number] => [
  origin[0] + across / mmPerPixel,
  origin[1] - up / mmPerPixel,
];

export const toPlane = (
  { origin, mmPerPixel }: typeof PlateInput.Type,
  x: number,
  y: number
): readonly [number, number] => [
  (x - origin[0]) * mmPerPixel,
  (origin[1] - y) * mmPerPixel,
];

export const colourAt = (plate: Plate, x: number, y: number): Colour => {
  const column = Math.round(x);
  const row = Math.round(y);

  if (column < 0 || row < 0 || column >= plate.width || row >= plate.height) {
    return [226, 226, 228];
  }

  const offset = (row * plate.width + column) * 3;

  return [
    item(plate.pixels, offset),
    item(plate.pixels, offset + 1),
    item(plate.pixels, offset + 2),
  ];
};

export const isSubject = ({ subject, width }: Plate, x: number, y: number) => {
  const share = subject.width / width;
  const column = Math.floor(x * share);
  const row = Math.floor(y * share);

  return (
    column >= 0 &&
    row >= 0 &&
    column < subject.width &&
    row < subject.height &&
    subject.cells[row * subject.width + column] === 1
  );
};

export const isIgnored = (
  { ignore = [] }: typeof PlateInput.Type,
  x: number,
  y: number
) =>
  ignore.some(
    ({ from, to }) =>
      x >= Math.min(from[0], to[0]) &&
      x <= Math.max(from[0], to[0]) &&
      y >= Math.min(from[1], to[1]) &&
      y <= Math.max(from[1], to[1])
  );

export interface Extent {
  readonly min: Vec3;
  readonly max: Vec3;
}

export const subjectBox = (plate: Plate) => {
  const { subject } = plate;
  const step = plate.width / subject.width;
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;

  for (const [place, value] of subject.cells.entries()) {
    const x = (place % subject.width) * step;
    const y = Math.floor(place / subject.width) * step;

    if (value === 1 && !isIgnored(plate, x, y)) {
      left = Math.min(left, x);
      right = Math.max(right, x + step);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y + step);
    }
  }

  const [minAcross, maxUp] = toPlane(plate, left, top);
  const [maxAcross, minUp] = toPlane(plate, right, bottom);

  return left === Infinity ? undefined : { minAcross, maxAcross, minUp, maxUp };
};

export interface AxisSpan {
  readonly axis: "x" | "y" | "z";
  readonly min: number;
  readonly max: number;
}

const span = (direction: Vec3, min: number, max: number): AxisSpan => {
  const index = direction.findIndex((value) => value !== 0);
  const flip = item(direction, index) < 0;

  return {
    axis: item(["x", "y", "z"] as const, index),
    min: flip ? -max : min,
    max: flip ? -min : max,
  };
};

export const subjectSpans = (plate: Plate): readonly AxisSpan[] => {
  const box = subjectBox(plate);

  if (box === undefined) {
    return [];
  }

  const { right, up } = cameraOf(plate.view);

  return [
    span(right, box.minAcross, box.maxAcross),
    span(up, box.minUp, box.maxUp),
  ];
};
