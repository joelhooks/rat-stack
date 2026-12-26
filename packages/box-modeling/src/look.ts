import { Match, Schema } from "effect";

import {
  cageBounds,
  mirrored,
  positionOf,
  topologyOf,
  triangles,
  vertexNormals,
} from "./cage.js";
import type { Cage, Topology } from "./cage.js";
import {
  blit,
  drawDot,
  drawLine,
  fillTriangle,
  layDepth,
  blankCanvas,
  paint,
} from "./canvas.js";
import type { Canvas, Colour } from "./canvas.js";
import { letterHeight, letterWidth, writeTag } from "./lettering.js";
import type { Model } from "./model.js";
import {
  measureOutline,
  plateCells,
  projectTo,
  rimOf,
  cellsOf,
  toCell,
  toWorld,
} from "./outline.js";
import type { Frame, OutlineGap, Trust } from "./outline.js";
import type { Form } from "./patch.js";
import { colourAt, subjectBox, toPixel, toPlane } from "./plate.js";
import type { Plate } from "./plate.js";
import { itemsOf, Kind, middleOf, partName, Point } from "./select.js";
import { Pose } from "./skin.js";
import { add, dot, item, mirrorX, round, scale, unit } from "./vector.js";
import type { Vec3 } from "./vector.js";
import { axisNames, cameraOf, View } from "./view.js";
import type { PlateView } from "./view.js";

export const Style = Schema.Literals([
  "cage",
  "smooth",
  "solid",
  "cage_outline",
  "smooth_outline",
]).annotate({
  description:
    "cage: wires over the picture. smooth: the subdivided surface, half see-through, with its wires. solid: the subdivided surface alone. cage_outline and smooth_outline: that shape's outline against the picture's.",
});

export const LookOptions = Schema.Struct({
  views: Schema.optionalKey(
    Schema.Array(View).check(Schema.isMinLength(1), Schema.isMaxLength(4))
  ),
  styles: Schema.optionalKey(
    Schema.Array(Style).check(Schema.isMinLength(1), Schema.isMaxLength(3))
  ),
  focus: Schema.optionalKey(
    Schema.Struct({
      at: Point,
      width: Schema.Finite.check(
        Schema.isBetween({ minimum: 0.1, maximum: 1e5 })
      ),
    }).annotate({
      description:
        "Zoom in: the point to centre on and how many millimetres each panel spans.",
    })
  ),
  numbers: Schema.optionalKey(
    Kind.annotate({
      description:
        "Write each part's name beside it, for the Ids pick. Best with a focus.",
    })
  ),
  around: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Draw every part of the model, joined at the seams with both halves, instead of only the part you are in.",
    })
  ),
  parts: Schema.optionalKey(
    Schema.Array(Schema.String).check(Schema.isMinLength(1)).annotate({
      description:
        "With around: draw only these parts, joined, such as a head without the body in front of it.",
    })
  ),
  mix: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Finite.check(Schema.isBetween({ minimum: -2, maximum: 2 }))
    ).annotate({
      description:
        'Show morphs on top of the model, each with a share, such as {"smile": 0.7, "jawOpen": 0.4}.',
    })
  ),
  pose: Schema.optionalKey(Pose),
  influence: Schema.optionalKey(
    Schema.NonEmptyString.annotate({
      description:
        "Colour the solid surface by how strongly this joint pulls: clay where it doesn't, pale yellow for a touch, orange for half, dark red for all of it.",
    })
  ),
  see_through: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "Also draw the wires hidden behind the surface, faintly.",
    })
  ),
  panel: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 200, maximum: 1200 }))
  ),
});

export const Landmark = Schema.Struct({ name: Schema.String, at: Point });

export interface Mark {
  readonly name: string;
  readonly view: typeof PlateView.Type;
  readonly at: readonly [number, number];
}

export interface Tint {
  readonly vertices: ReadonlyMap<number, Colour>;
  readonly faces: ReadonlyMap<number, Colour>;
}

export const noTint: Tint = { vertices: new Map(), faces: new Map() };

export interface Scene {
  readonly model: Model;
  readonly surface: typeof Cage.Type;
  readonly plates: ReadonlyMap<typeof PlateView.Type, Plate>;
  readonly landmarks: readonly (typeof Landmark.Type)[];
  readonly marks: readonly Mark[];
  readonly trust: readonly (typeof Trust.Type)[];
  readonly tint: Tint;
  readonly heat: readonly number[];
}

const paper: Colour = [236, 236, 238];

const ink: Colour = [24, 28, 36];

const wire: Colour = [10, 92, 214];

const twinWire: Colour = [120, 160, 216];

const chosen: Colour = [255, 120, 0];

const landmarkColour: Colour = [0, 122, 92];

const pictureRim: Colour = [0, 150, 80];

const clay: Colour = [206, 196, 186];

const heatStops: readonly (readonly [number, Colour])[] = [
  [0, clay],
  [0.02, [250, 232, 150]],
  [0.5, [240, 130, 30]],
  [1, [135, 10, 30]],
];

const heatColour = (share: number): Colour => {
  const above = Math.max(
    1,
    heatStops.findIndex(([stop]) => share <= stop)
  );

  const [low, from] = item(heatStops, above - 1);
  const [high, to] = item(heatStops, above);
  const along = Math.min(1, Math.max(0, (share - low) / (high - low)));

  return [
    from[0] + (to[0] - from[0]) * along,
    from[1] + (to[1] - from[1]) * along,
    from[2] + (to[2] - from[2]) * along,
  ];
};

const PANEL = 460;

const isPlateView = (view: typeof View.Type): view is typeof PlateView.Type =>
  view !== "three_quarter" && view !== "back_quarter";

export const plateFor = (scene: Scene, view: typeof View.Type) =>
  isPlateView(view) ? scene.plates.get(view) : undefined;

const niceStep = (span: number) => {
  const rough = span / 8;
  const power = 10 ** Math.floor(Math.log10(rough));
  const lead = rough / power;

  if (lead < 1.5) {
    return power;
  }

  if (lead < 3.5) {
    return power * 2;
  }

  return lead < 7.5 ? power * 5 : power * 10;
};

export const frameFor = (
  scene: Scene,
  view: typeof View.Type,
  focus: (typeof LookOptions.Type)["focus"],
  size: number
): Frame => {
  const camera = cameraOf(view);
  const plate = plateFor(scene, view);
  const { min, max } = cageBounds(scene.model.cage);

  if (focus !== undefined) {
    const middle: Vec3 = [
      focus.at.x ?? (min[0] + max[0]) / 2,
      focus.at.y ?? (min[1] + max[1]) / 2,
      focus.at.z ?? (min[2] + max[2]) / 2,
    ];

    const [across, up] = camera.project(middle);

    return {
      left: across - focus.width / 2,
      top: up + focus.width / 2,
      mmPerCell: focus.width / size,
      width: size,
      height: size,
    };
  }

  const form =
    scene.model.cage.positions.length === 0
      ? []
      : [
          ...scene.model.cage.positions,
          ...(scene.model.mirror
            ? scene.model.cage.positions.map(mirrorX)
            : []),
        ].map(camera.project);

  const box = plate === undefined ? undefined : subjectBox(plate);
  const acrosses = form.map(([across]) => across);
  const ups = form.map(([, up]) => up);

  if (form.length === 0 && plate !== undefined && box === undefined) {
    const [left, top] = toPlane(plate, 0, 0);

    return {
      left,
      top,
      mmPerCell:
        (Math.max(plate.width, plate.height) * plate.mmPerPixel) / size,
      width: size,
      height: size,
    };
  }

  const left = Math.min(
    ...acrosses,
    ...(box === undefined ? [] : [box.minAcross])
  );

  const right = Math.max(
    ...acrosses,
    ...(box === undefined ? [] : [box.maxAcross])
  );

  const bottom = Math.min(...ups, ...(box === undefined ? [] : [box.minUp]));
  const top = Math.max(...ups, ...(box === undefined ? [] : [box.maxUp]));
  const known = Number.isFinite(left) && Number.isFinite(top);
  const span = known ? Math.max(right - left, top - bottom, 1e-3) * 1.16 : 100;

  return {
    left: known ? (left + right) / 2 - span / 2 : -50,
    top: known ? (top + bottom) / 2 + span / 2 : 50,
    mmPerCell: span / size,
    width: size,
    height: size,
  };
};

const drawPicture = (canvas: Canvas, plate: Plate, frame: Frame) => {
  const reach = frame.mmPerCell / plate.mmPerPixel;
  const samples = Math.max(1, Math.min(4, Math.round(reach)));

  for (let y = 0; y < frame.height; y += 1) {
    for (let x = 0; x < frame.width; x += 1) {
      const [px, py] = toPixel(plate, ...toWorld(frame, x, y));
      const total: [number, number, number] = [0, 0, 0];

      for (let dy = 0; dy < samples; dy += 1) {
        for (let dx = 0; dx < samples; dx += 1) {
          const found = colourAt(
            plate,
            px + (dx * reach) / samples,
            py + (dy * reach) / samples
          );

          total[0] += found[0];
          total[1] += found[1];
          total[2] += found[2];
        }
      }

      const share = 1 / (samples * samples);

      paint(canvas, x, y, [
        total[0] * share,
        total[1] * share,
        total[2] * share,
      ]);
      paint(canvas, x, y, [255, 255, 255], 0.3);
    }
  }
};

const label = (value: number) => String(round(value));

const rulesBetween = (from: number, span: number, step: number) => {
  const first = Math.ceil(from / step);

  const count = Math.min(
    200,
    Math.max(0, Math.ceil((from + span) / step) - first)
  );

  return Array.from({ length: count }, (_, place) => (first + place) * step);
};

const drawGrid = (canvas: Canvas, view: typeof View.Type, frame: Frame) => {
  const [acrossName, upName] = axisNames(view);

  if (acrossName === "" || upName === "") {
    return;
  }

  const { right, up } = cameraOf(view);
  const flipAcross = right.some((value) => value < 0) ? -1 : 1;
  const flipUp = up.some((value) => value < 0) ? -1 : 1;
  const span = frame.width * frame.mmPerCell;
  const step = niceStep(span);

  for (const across of rulesBetween(frame.left, span, step)) {
    const [x] = toCell(frame, across, 0);
    const middle = Math.abs(across) < step / 1000;

    for (let y = 0; y < frame.height; y += 1) {
      paint(canvas, Math.round(x), y, ink, middle ? 0.35 : 0.1);
    }

    const text = label(across * flipAcross);

    writeTag(
      canvas,
      text,
      x - (text.length * letterWidth) / 2,
      frame.height - letterHeight - 4,
      ink,
      paper
    );
  }

  for (const height of rulesBetween(frame.top - span, span, step)) {
    const [, y] = toCell(frame, 0, height);
    const middle = Math.abs(height) < step / 1000;

    for (let x = 0; x < frame.width; x += 1) {
      paint(canvas, x, Math.round(y), ink, middle ? 0.35 : 0.1);
    }

    writeTag(canvas, label(height * flipUp), 0, y - 5, ink, paper);
  }
};

const layCage = (
  canvas: Canvas,
  cage: typeof Cage.Type,
  points: readonly Vec3[]
) => {
  for (const { corners } of triangles(cage)) {
    layDepth(canvas, [
      item(points, corners[0]),
      item(points, corners[1]),
      item(points, corners[2]),
    ]);
  }
};

const drawSurface = (
  canvas: Canvas,
  view: typeof View.Type,
  { surface, heat }: Pick<Scene, "surface" | "heat">,
  project: (point: Vec3) => Vec3,
  strength: number
) => {
  const { right, up, forward } = cameraOf(view);

  const light = unit(
    add(scale(forward, -1), add(scale(up, 0.55), scale(right, -0.45)))
  );

  const normals = vertexNormals(surface, false);

  const shades = normals.map(
    (normal) => 0.32 + 0.68 * Math.max(0, dot(normal, light))
  );

  const points = surface.positions.map(project);

  layCage(canvas, surface, points);

  for (const { corners } of triangles(surface)) {
    const lit = corners.map((vertex) => item(shades, vertex));
    const warm = corners.map((vertex) => heat[vertex] ?? 0);

    fillTriangle(
      canvas,
      [
        item(points, corners[0]),
        item(points, corners[1]),
        item(points, corners[2]),
      ],
      ([first, second, third]) => {
        const shade =
          item(lit, 0) * first + item(lit, 1) * second + item(lit, 2) * third;

        const base = heatColour(
          item(warm, 0) * first + item(warm, 1) * second + item(warm, 2) * third
        );

        return [base[0] * shade, base[1] * shade, base[2] * shade];
      },
      strength,
      1e-3
    );
  }
};

const drawCage = (
  canvas: Canvas,
  topology: Topology,
  scene: Scene,
  project: (point: Vec3) => Vec3,
  options: typeof LookOptions.Type,
  slack: number,
  faint: boolean
) => {
  const { cage } = topology;
  const points = cage.positions.map(project);
  const twins = cage.positions.map((point) => project(mirrorX(point)));
  const hidden = options.see_through === true ? 0.18 : 0;

  if (scene.model.mirror) {
    for (const [a, b] of topology.edges) {
      drawLine(
        canvas,
        item(twins, a),
        item(twins, b),
        { colour: twinWire, width: 1, strength: faint ? 0.35 : 0.8, hidden: 0 },
        slack
      );
    }
  }

  const tinted = new Map(scene.tint.faces);

  if (scene.model.selected.kind === "faces") {
    for (const face of scene.model.selected.ids) {
      tinted.set(face, chosen);
    }
  }

  for (const { face, corners } of triangles(cage)) {
    const colour = tinted.get(face);

    if (colour !== undefined) {
      fillTriangle(
        canvas,
        [
          item(points, corners[0]),
          item(points, corners[1]),
          item(points, corners[2]),
        ],
        () => colour,
        0.42,
        slack
      );
    }
  }

  const marked = new Set(
    scene.model.selected.kind === "edges" ? scene.model.selected.ids : []
  );

  for (const [id, [a, b]] of topology.edges.entries()) {
    const picked = marked.has(id);

    drawLine(
      canvas,
      item(points, a),
      item(points, b),
      {
        colour: picked ? chosen : wire,
        width: picked ? 3 : 1,
        strength: faint && !picked ? 0.5 : 1,
        hidden: picked ? 0.4 : hidden,
      },
      slack
    );
  }

  const dots = new Map(scene.tint.vertices);

  if (scene.model.selected.kind === "vertices") {
    for (const vertex of scene.model.selected.ids) {
      dots.set(vertex, chosen);
    }
  }

  for (const [vertex, colour] of dots) {
    const [x, y] = item(points, vertex);

    drawDot(canvas, x, y, 3, colour);
  }
};

const isFacing = (canvas: Canvas, [x, y, depth]: Vec3, slack: number) => {
  const column = Math.round(x);
  const row = Math.round(y);

  return (
    column >= 0 &&
    row >= 0 &&
    column < canvas.width &&
    row < canvas.height &&
    depth <= item(canvas.depth, row * canvas.width + column) + slack
  );
};

const drawNumbers = (
  canvas: Canvas,
  form: Form,
  topology: Topology,
  kind: typeof Kind.Type,
  project: (point: Vec3) => Vec3,
  slack: number
) => {
  for (const id of itemsOf(topology, kind)) {
    const placed = project(middleOf(topology, kind, id));

    if (isFacing(canvas, placed, slack * 3)) {
      const text = partName(form, topology, kind, id);

      writeTag(
        canvas,
        text,
        placed[0] - (text.length * letterWidth) / 2,
        placed[1] - 5,
        [150, 20, 90],
        [255, 255, 255]
      );
    }
  }
};

const drawLandmarks = (
  canvas: Canvas,
  view: typeof View.Type,
  scene: Scene,
  frame: Frame
) => {
  const camera = cameraOf(view);

  const cross = (x: number, y: number, colour: Colour) => {
    for (let step = -4; step <= 4; step += 1) {
      paint(canvas, Math.round(x) + step, Math.round(y), colour);
      paint(canvas, Math.round(x), Math.round(y) + step, colour);
    }
  };

  const drawn: { x: number; y: number }[] = [];

  const placed = scene.landmarks
    .flatMap(({ name, at: spot }) => {
      const unknown = (["x", "y", "z"] as const).some(
        (axis, index) =>
          spot[axis] === undefined &&
          Math.abs(item(camera.forward, index)) < 0.99
      );

      const [across, up, depth] = camera.project([
        spot.x ?? 0,
        spot.y ?? 0,
        spot.z ?? 0,
      ]);

      const [x, y] = toCell(frame, across, up);
      const inside = x >= 0 && y >= 0 && x < frame.width && y < frame.height;

      return unknown || !inside ? [] : [{ name, x, y, depth }];
    })
    .toSorted((a, b) => a.depth - b.depth);

  for (const { name, x, y } of placed) {
    if (drawn.every((other) => Math.hypot(other.x - x, other.y - y) > 6)) {
      drawn.push({ x, y });
      cross(x, y, landmarkColour);
      writeTag(canvas, name, x + 5, y - 11, landmarkColour, paper);
    }
  }

  for (const mark of scene.marks) {
    if (mark.view === view) {
      const [x, y] = toCell(frame, ...mark.at);

      drawDot(canvas, x, y, 2, [214, 150, 0]);
    }
  }
};

const drawNames = (
  canvas: Canvas,
  scene: Scene,
  project: (point: Vec3) => Vec3,
  slack: number
) => {
  for (const [name, { kind, vertices, locked }] of scene.model.names) {
    if (kind === "ring") {
      const colour: Colour = locked ? [150, 0, 160] : [0, 130, 150];

      const seen = vertices
        .map((vertex) => project(positionOf(scene.model.cage, vertex)))
        .filter((spot) => isFacing(canvas, spot, slack * 3));

      const [first] = seen;

      for (const [x, y] of seen) {
        drawDot(canvas, x, y, 2, colour);
      }

      if (first !== undefined) {
        writeTag(canvas, name, first[0] + 5, first[1] + 4, colour, paper);
      }
    }
  }
};

const drawRim = (
  canvas: Canvas,
  cells: Uint8Array,
  frame: Frame,
  colour: Colour
) => {
  for (const place of rimOf(cells, frame)) {
    const x = place % frame.width;
    const y = Math.floor(place / frame.width);

    paint(canvas, x, y, colour);
    paint(canvas, x + 1, y, colour);
    paint(canvas, x, y + 1, colour);
  }
};

const wholeOf = (scene: Scene, form: "cage" | "smooth") => {
  if (form === "smooth") {
    return scene.surface;
  }

  return scene.model.mirror ? mirrored(scene.model.cage) : scene.model.cage;
};

export const gapsOf = (
  scene: Scene,
  cells: number
): readonly (typeof OutlineGap.Type)[] =>
  scene.model.cage.faces.length === 0
    ? []
    : [...scene.plates.values()].flatMap((plate) =>
        (["cage", "smooth"] as const).flatMap((form) => {
          const gap = measureOutline(
            plate,
            wholeOf(scene, form),
            form,
            frameFor(scene, plate.view, undefined, cells),
            scene.trust
          );

          return gap === undefined ? [] : [gap];
        })
      );

const drawPanel = (
  scene: Scene,
  topology: Topology,
  view: typeof View.Type,
  style: typeof Style.Type,
  options: typeof LookOptions.Type,
  gaps: readonly (typeof OutlineGap.Type)[]
) => {
  const size = options.panel ?? PANEL;
  const frame = frameFor(scene, view, options.focus, size);
  const canvas = blankCanvas(size, size, paper);
  const project = projectTo(view, frame);
  const plate = plateFor(scene, view);
  const slack = frame.mmPerCell * 1.5;

  if (plate !== undefined && style !== "solid") {
    drawPicture(canvas, plate, frame);
  }

  drawGrid(canvas, view, frame);

  if (scene.model.cage.faces.length > 0) {
    const draw = Match.value(style).pipe(
      Match.when("cage", () => () => {
        const whole = wholeOf(scene, "cage");

        layCage(canvas, whole, whole.positions.map(project));
        drawCage(canvas, topology, scene, project, options, slack, false);
      }),
      Match.when("smooth", () => () => {
        drawSurface(
          canvas,
          view,
          scene,
          project,
          plate === undefined ? 1 : 0.6
        );
        drawCage(canvas, topology, scene, project, options, slack * 3, true);
      }),
      Match.when("solid", () => () => {
        drawSurface(canvas, view, scene, project, 1);
      }),
      Match.when("cage_outline", () => () => {
        drawRim(
          canvas,
          cellsOf(wholeOf(scene, "cage"), view, frame),
          frame,
          wire
        );
      }),
      Match.when("smooth_outline", () => () => {
        drawRim(canvas, cellsOf(scene.surface, view, frame), frame, chosen);
      }),
      Match.exhaustive
    );

    draw();
  }

  if (
    plate !== undefined &&
    (style === "cage_outline" || style === "smooth_outline")
  ) {
    drawRim(canvas, plateCells(plate, frame), frame, pictureRim);
  }

  if (options.numbers !== undefined && style === "cage") {
    drawNumbers(canvas, scene.model, topology, options.numbers, project, slack);
  }

  if (style === "cage" || style === "smooth") {
    drawNames(canvas, scene, project, slack);
  }

  if (style !== "solid") {
    drawLandmarks(canvas, view, scene, frame);
  }

  const form =
    style === "smooth" || style === "smooth_outline" ? "smooth" : "cage";

  const gap = gaps.find((one) => one.view === view && one.form === form);

  const title = [view, style, options.influence ?? ""]
    .map((word) => word.replaceAll("_", " "))
    .join(" ")
    .trim();

  writeTag(
    canvas,
    gap === undefined || style === "solid"
      ? title
      : `${title}  gap ${gap.meanMm} mm, missing ${gap.missing.meanMm} mm`,
    2,
    2,
    ink,
    paper
  );

  return canvas;
};

export const defaultViews: readonly (typeof View.Type)[] = [
  "front",
  "left",
  "top",
  "three_quarter",
];

export const drawLook = (
  scene: Scene,
  options: typeof LookOptions.Type,
  gaps: readonly (typeof OutlineGap.Type)[]
): Canvas => {
  const views = options.views ?? defaultViews;

  const styles =
    options.styles ?? (options.influence === undefined ? ["cage"] : ["solid"]);

  const topology = topologyOf(scene.model.cage);

  const panels = styles.flatMap((style) =>
    views.map((view) => drawPanel(scene, topology, view, style, options, gaps))
  );

  const size = options.panel ?? PANEL;

  const columns = styles.length === 1 && views.length === 4 ? 2 : views.length;

  const rows = Math.ceil(panels.length / columns);

  const sheet = blankCanvas(
    columns * size + (columns - 1) * 4,
    rows * size + (rows - 1) * 4,
    ink
  );

  for (const [place, panel] of panels.entries()) {
    blit(
      sheet,
      panel,
      (place % columns) * (size + 4),
      Math.floor(place / columns) * (size + 4)
    );
  }

  return sheet;
};
