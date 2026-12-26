import { item } from "./vector.js";
import type { Vec3 } from "./vector.js";

export type Colour = readonly [number, number, number];

export interface Canvas {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
  readonly depth: Float32Array;
}

export const blankCanvas = (
  width: number,
  height: number,
  [red, green, blue]: Colour
): Canvas => {
  const pixels = new Uint8Array(width * height * 3);

  for (let offset = 0; offset < pixels.length; offset += 3) {
    pixels[offset] = red;
    pixels[offset + 1] = green;
    pixels[offset + 2] = blue;
  }

  return {
    width,
    height,
    pixels,
    depth: new Float32Array(width * height).fill(Number.POSITIVE_INFINITY),
  };
};

export const paint = (
  canvas: Canvas,
  x: number,
  y: number,
  colour: Colour,
  strength = 1
) => {
  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) {
    return;
  }

  const offset = (y * canvas.width + x) * 3;

  for (const channel of [0, 1, 2] as const) {
    const under = item(canvas.pixels, offset + channel);

    canvas.pixels[offset + channel] =
      under + (colour[channel] - under) * strength;
  }
};

const eachPixel = (
  canvas: Canvas,
  [a, b, c]: readonly [Vec3, Vec3, Vec3],
  visit: (
    x: number,
    y: number,
    weights: readonly [number, number, number]
  ) => void
) => {
  const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

  if (Math.abs(area) < 1e-9) {
    return;
  }

  const left = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])));

  const right = Math.min(
    canvas.width - 1,
    Math.ceil(Math.max(a[0], b[0], c[0]))
  );

  const top = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])));

  const bottom = Math.min(
    canvas.height - 1,
    Math.ceil(Math.max(a[1], b[1], c[1]))
  );

  for (let y = top; y <= bottom; y += 1) {
    for (let x = left; x <= right; x += 1) {
      const second =
        ((x - a[0]) * (c[1] - a[1]) - (y - a[1]) * (c[0] - a[0])) / area;

      const third =
        ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) / area;

      const first = 1 - second - third;

      if (first >= -1e-4 && second >= -1e-4 && third >= -1e-4) {
        visit(x, y, [first, second, third]);
      }
    }
  }
};

export type Corners = readonly [Vec3, Vec3, Vec3];

const depthAt = (
  [a, b, c]: Corners,
  [first, second, third]: readonly [number, number, number]
) => a[2] * first + b[2] * second + c[2] * third;

export const layDepth = (canvas: Canvas, corners: Corners) => {
  eachPixel(canvas, corners, (x, y, weights) => {
    const place = y * canvas.width + x;

    canvas.depth[place] = Math.min(
      item(canvas.depth, place),
      depthAt(corners, weights)
    );
  });
};

export const fillTriangle = (
  canvas: Canvas,
  corners: Corners,
  colour: (weights: readonly [number, number, number]) => Colour,
  strength: number,
  slack: number
) => {
  eachPixel(canvas, corners, (x, y, weights) => {
    if (
      depthAt(corners, weights) <=
      item(canvas.depth, y * canvas.width + x) + slack
    ) {
      paint(canvas, x, y, colour(weights), strength);
    }
  });
};

export interface Stroke {
  readonly colour: Colour;
  readonly width: number;
  readonly strength: number;
  readonly hidden: number;
}

const seenAt = (
  canvas: Canvas,
  x: number,
  y: number,
  depth: number,
  slack: number
) => {
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      const nx = x + dx;
      const ny = y + dy;

      if (
        nx < 0 ||
        ny < 0 ||
        nx >= canvas.width ||
        ny >= canvas.height ||
        depth <= item(canvas.depth, ny * canvas.width + nx) + slack
      ) {
        return true;
      }
    }
  }

  return false;
};

const insideCanvas = (
  { width, height }: Canvas,
  a: Vec3,
  b: Vec3
): readonly [Vec3, Vec3] | undefined => {
  let from = 0;
  let to = 1;

  for (const [axis, size] of [
    [0, width],
    [1, height],
  ] as const) {
    const start = a[axis];
    const run = b[axis] - start;
    const low = -4 - start;
    const high = size + 4 - start;

    if (run === 0) {
      if (low > 0 || high < 0) {
        return undefined;
      }
    } else {
      from = Math.max(from, Math.min(low / run, high / run));
      to = Math.min(to, Math.max(low / run, high / run));
    }
  }

  const along = (share: number): Vec3 => [
    a[0] + (b[0] - a[0]) * share,
    a[1] + (b[1] - a[1]) * share,
    a[2] + (b[2] - a[2]) * share,
  ];

  if (from > to) {
    return undefined;
  }

  return from === 0 && to === 1 ? [a, b] : [along(from), along(to)];
};

export const drawLine = (
  canvas: Canvas,
  start: Vec3,
  end: Vec3,
  stroke: Stroke,
  slack: number
) => {
  const kept = insideCanvas(canvas, start, end);

  if (kept === undefined) {
    return;
  }

  const [a, b] = kept;

  const steps = Math.max(
    1,
    Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])))
  );

  const steep = Math.abs(b[1] - a[1]) > Math.abs(b[0] - a[0]);

  for (let step = 0; step <= steps; step += 1) {
    const share = step / steps;
    const x = Math.round(a[0] + (b[0] - a[0]) * share);
    const y = Math.round(a[1] + (b[1] - a[1]) * share);
    const depth = a[2] + (b[2] - a[2]) * share;

    const strength = seenAt(canvas, x, y, depth, slack)
      ? stroke.strength
      : stroke.hidden;

    if (strength > 0) {
      for (let across = 0; across < stroke.width; across += 1) {
        const shift = across - Math.floor(stroke.width / 2);

        paint(
          canvas,
          steep ? x + shift : x,
          steep ? y : y + shift,
          stroke.colour,
          strength
        );
      }
    }
  }
};

export const drawDot = (
  canvas: Canvas,
  x: number,
  y: number,
  radius: number,
  colour: Colour
) => {
  for (let dy = -radius; dy <= radius; dy += 1) {
    for (let dx = -radius; dx <= radius; dx += 1) {
      if (dx * dx + dy * dy <= radius * radius + 0.5) {
        paint(canvas, Math.round(x) + dx, Math.round(y) + dy, colour);
      }
    }
  }
};

export const fillBox = (
  canvas: Canvas,
  x: number,
  y: number,
  width: number,
  height: number,
  colour: Colour,
  strength = 1
) => {
  for (let dy = 0; dy < height; dy += 1) {
    for (let dx = 0; dx < width; dx += 1) {
      paint(canvas, x + dx, y + dy, colour, strength);
    }
  }
};

export const blit = (
  target: Canvas,
  source: Canvas,
  left: number,
  top: number
) => {
  for (let y = 0; y < source.height; y += 1) {
    const from = y * source.width * 3;

    target.pixels.set(
      source.pixels.subarray(from, from + source.width * 3),
      ((top + y) * target.width + left) * 3
    );
  }
};
