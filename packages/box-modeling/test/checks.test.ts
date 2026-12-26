import { describe, expect, it } from "@effect/vitest";

import { mirrored } from "../src/cage.js";
import type { Cage } from "../src/cage.js";
import { checkCage } from "../src/check.js";
import type { Trust } from "../src/outline.js";
import { ownerOf } from "../src/outline.js";
import { fromPart, toPart } from "../src/part.js";
import { emptyForm } from "../src/patch.js";
import { subjectOf } from "../src/plate.js";
import { build, halfOf, joinCages, Primitive } from "../src/shapes.js";
import { item } from "../src/vector.js";

const cube = (size: number, segments: number) =>
  build(
    Primitive.cases.Box.make({
      size: { x: size, y: size, z: size },
      segments: { x: segments, y: segments, z: segments },
    })
  );

const shifted = (cage: typeof Cage.Type, x: number): typeof Cage.Type => ({
  ...cage,
  positions: cage.positions.map((point) => [point[0] + x, point[1], point[2]]),
});

const check = (
  cage: typeof Cage.Type,
  rings: { x: number; y: number }[] = []
) =>
  checkCage(
    cage,
    cage,
    false,
    rings.map((at, index) => ({ name: `ring ${index}`, at }))
  ).report;

describe("the topology check", () => {
  it("passes a clean box and finds its eight three-edge corners", () => {
    const report = check(cube(10, 2));

    expect(report.verdict).toContain("Clean");
    expect(report.poles.map(({ edges }) => edges)).toEqual(
      Array.from({ length: 8 }, () => 3)
    );
    expect(report.thinnest?.mm).toBe(10);
  });

  it("finds a face that isn't a quad, a flipped face and an open border", () => {
    const { positions, faces } = cube(10, 2);
    const [first = [], second = [], ...others] = faces;

    const report = check({
      positions,
      faces: [first.slice(0, 3), second.toReversed(), ...others.slice(1)],
    });

    expect(report.notQuads).toHaveLength(1);
    expect(report.flippedFaces.length).toBeGreaterThan(0);
    expect(report.openBorders.length).toBeGreaterThan(0);
    expect(report.verdict).toContain("Needs work");
  });

  it("finds a surface passing through another, and not two that sit apart", () => {
    const inside = joinCages(cube(10, 2), shifted(cube(4, 1), 5));
    const apart = joinCages(cube(10, 2), shifted(cube(4, 1), 20));

    expect(check(inside).crossings.length).toBeGreaterThan(0);
    expect(check(apart).crossings).toEqual([]);
  });

  it("copes with one far piece beside a dense part", () => {
    const report = check(joinCages(cube(10, 24), shifted(cube(4, 1), 4000)));

    expect(report.verdict).toContain("Clean");
  });

  it("starts from a point where faces meet, and finds the four rings round a box's sides", () => {
    const { rings } = checkCage(cube(10, 4), cube(10, 4), false, [
      { name: "middle", at: { x: 0, y: -5, z: 0 } },
    ]).report;

    expect(rings.map(({ cleanRings }) => cleanRings)).toEqual([4]);
  });

  it("counts clean rings round a spot, and names what stops them", () => {
    const tube = build(
      Primitive.cases.Tube.make({
        along: "z",
        radius: 5,
        length: 12,
        sides: 8,
        segments: 3,
      })
    );

    const { rings } = checkCage(tube, tube, false, [
      { name: "opening", at: { x: 0, y: 0, z: 6 } },
    ]).report;

    expect(rings.map(({ cleanRings }) => cleanRings)).toEqual([3]);
  });
});

const turned = (cage: typeof Cage.Type): typeof Cage.Type => ({
  ...cage,
  faces: cage.faces.map((face) => face.toReversed()),
});

const halfSaid = (cage: typeof Cage.Type) =>
  checkCage(cage, mirrored(cage), true, []).report.verdict;

describe("what the check used to call clean", () => {
  const box = cube(10, 2);

  const strip: typeof Cage.Type = {
    positions: [0, 1, 2, 1].flatMap((x) => [
      [x, 0, 0] as const,
      [x, 1, 0] as const,
    ]),
    faces: [
      [0, 2, 3, 1],
      [2, 4, 5, 3],
      [4, 6, 7, 5],
    ],
  };

  it.each([
    ["the same box twice", joinCages(box, box), "lie exactly on others"],
    ["a box turned inside out", turned(box), "24 faces look inside out"],
    [
      "one box of two turned inside out",
      joinCages(box, turned(shifted(box, 30))),
      "24 faces look inside out",
    ],
    [
      "a squashed box",
      {
        ...box,
        positions: box.positions.map(([x, y]) => [x, y, 0] as const),
      },
      "have no area",
    ],
    ["a strip folded back on itself", strip, "folded flat"],
  ])("%s", (_, cage, said) => {
    expect(check(cage).verdict).toContain(said);
  });

  it("a wall on the middle line, and a half that is inside out, under a mirror", () => {
    const half = halfOf(box) ?? box;

    const wall = half.positions.flatMap(([x], vertex) =>
      x === 0 ? [vertex] : []
    );

    const closed = { ...half, faces: [...half.faces, wall.slice(0, 4)] };

    expect(halfSaid(half)).toContain("Clean");
    expect(halfSaid(closed)).toContain("wall on the middle line");
    expect(halfSaid(turned(half))).toContain("look inside out");
  });
});

it("a half and its mirror make the whole again", () => {
  const whole = cube(10, 2);
  const half = halfOf(whole);

  expect(
    half === undefined ? undefined : mirrored(half).positions
  ).toHaveLength(whole.positions.length);
});

it("a soft glow behind the subject isn't taken for the subject", () => {
  const size = 120;
  const pixels = new Uint8Array(size * size * 3);

  for (let place = 0; place < size * size; place += 1) {
    const x = place % size;
    const y = Math.floor(place / size);
    const reach = Math.hypot(x - 60, y - 60);
    const glow = 120 + 22 * Math.exp(-((reach / 45) ** 2));
    const subject = reach < 20;

    pixels.set(subject ? [190, 160, 150] : [glow, glow, glow], place * 3);
  }

  const found = subjectOf(pixels, size, size, 9).cells.reduce(
    (total, cell) => total + cell,
    0
  );

  expect(found / (Math.PI * 20 ** 2)).toBeCloseTo(1, 1);
});

describe("which picture wins", () => {
  const trust: readonly (typeof Trust.Type)[] = [
    { axis: "x", view: "front" },
    { axis: "x", view: "top", max: { y: -8 } },
  ];

  it.each([
    [{ x: 1, y: -20 }, "top", "top"],
    [{ x: 1, y: 5 }, "top", "front"],
    [{ x: 1, z: 5 }, "front", "front"],
  ] as const)("at %o, asked by %s, it is %s", (spot, asking, winner) => {
    expect(ownerOf(trust, "x", spot, asking)).toBe(winner);
  });
});

it("a part file keeps its rings, and locks them unless it says otherwise", () => {
  const cage = cube(10, 1);

  const saved = toPart({
    ...emptyForm(false, 2),
    cage,
    names: new Map([
      ["rim", { kind: "ring", vertices: [0, 1, 2, 3], locked: false }],
    ]),
  });

  expect(fromPart(saved).names.get("rim")?.locked).toBe(false);
  expect(
    fromPart({
      units: "mm",
      verts: saved.verts,
      faces: saved.faces,
      rings: { rim: [0, 1, 2, 3] },
    }).names.get("rim")
  ).toEqual({ kind: "ring", vertices: [0, 1, 2, 3], locked: true });
  expect(item(saved.verts, 0)).toEqual(item(cage.positions, 0));
});
