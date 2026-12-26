import { Schema } from "effect";

import { Cage } from "./cage.js";
import type { Names } from "./names.js";
import type { Form } from "./patch.js";
import { Pulls } from "./skin.js";
import { Vector } from "./vector.js";

const Ids = Schema.Array(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)));

const NamedIds = Schema.Record(Schema.String, Ids);

export const SavedPart = Schema.Struct({
  units: Schema.Literal("mm"),
  verts: Schema.Array(Vector),
  faces: Cage.fields.faces,
  rings: Schema.optionalKey(NamedIds),
  groups: Schema.optionalKey(NamedIds),
  locked: Schema.optionalKey(Schema.Array(Schema.String)),
  mirror: Schema.optionalKey(Schema.Boolean),
  ids: Schema.optionalKey(Schema.Array(Schema.String)),
  version: Schema.optionalKey(Schema.Natural),
  weights: Schema.optionalKey(Schema.Record(Schema.String, Pulls)),
}).check(
  Schema.makeFilter(({ verts, faces, rings = {}, groups = {} }) => {
    const used = [
      ...faces.flat(),
      ...Object.values(rings).flat(),
      ...Object.values(groups).flat(),
    ];

    const missing = used.find((id) => id >= verts.length);

    return missing === undefined
      ? undefined
      : `point ${missing} is used, but there are only ${verts.length} points`;
  })
);

export const decodePart = Schema.decodeUnknownEffect(
  Schema.fromJsonString(SavedPart)
);

export const encodePart = Schema.encodeEffect(Schema.fromJsonString(SavedPart));

const listed = (names: Names, kind: "ring" | "group") =>
  Object.fromEntries(
    [...names].flatMap(([name, entry]) =>
      entry.kind === kind ? [[name, entry.vertices]] : []
    )
  );

export const toPart = ({
  cage,
  names,
  mirror,
  points,
}: Form): typeof SavedPart.Type => ({
  units: "mm",
  mirror,
  ids: points,
  verts: cage.positions,
  faces: cage.faces,
  rings: listed(names, "ring"),
  groups: listed(names, "group"),
  locked: [...names].flatMap(([name, { locked }]) => (locked ? [name] : [])),
});

export const fromPart = ({
  verts,
  faces,
  rings = {},
  groups = {},
  locked = Object.keys(rings),
  mirror,
}: typeof SavedPart.Type) => {
  const held = new Set(locked);

  const entry =
    (kind: "ring" | "group") =>
    ([name, vertices]: readonly [string, readonly number[]]) =>
      [name, { kind, vertices, locked: held.has(name) }] as const;

  const names: Names = new Map([
    ...Object.entries(groups).map(entry("group")),
    ...Object.entries(rings).map(entry("ring")),
  ]);

  return {
    cage: { positions: verts, faces },
    names,
    mirror:
      mirror ??
      (verts.every(([x]) => x > -1e-4) &&
        verts.some(([x]) => Math.abs(x) <= 1e-4)),
  };
};

export const toObj = ({ verts, faces, rings = {} }: typeof SavedPart.Type) =>
  [
    "# millimetres, +X the subject's left, -Y the front, +Z up",
    ...Object.entries(rings).map(
      ([name, ids]) => `# ring ${name}: ${ids.length} points`
    ),
    "o part",
    ...verts.map(([x, y, z]) => `v ${x} ${y} ${z}`),
    ...faces.map((face) => `f ${face.map((vertex) => vertex + 1).join(" ")}`),
    "",
  ].join("\n");
