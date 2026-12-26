import { Schema } from "effect";

import type { Cage } from "./cage.js";
import type { Named, Names } from "./names.js";
import { item, Vector } from "./vector.js";
import type { Vec3 } from "./vector.js";

export const PartId = Schema.String.check(
  Schema.isPattern(/^(?:\+|[1-9]\d*)\.(?:0|[1-9]\d*)$/u)
);

const Corners = Schema.Array(PartId);

const NamedParts = Schema.Struct({
  kind: Schema.Literals(["ring", "group"]),
  points: Corners,
  locked: Schema.Boolean,
});

const Settings = Schema.Struct({
  mirror: Schema.Boolean,
  levels: Schema.Int,
});

const changeOf = <S extends Schema.Top>(value: S) => ({
  was: Schema.NullOr(value),
  now: Schema.NullOr(value),
});

export const Patch = Schema.Struct({
  points: Schema.Array(Schema.Struct({ id: PartId, ...changeOf(Vector) })),
  faces: Schema.Array(Schema.Struct({ id: PartId, ...changeOf(Corners) })),
  names: Schema.Array(
    Schema.Struct({ name: Schema.String, ...changeOf(NamedParts) })
  ),
  settings: Schema.optionalKey(Schema.Struct({ was: Settings, now: Settings })),
});

export interface Form {
  readonly cage: typeof Cage.Type;
  readonly points: readonly string[];
  readonly faces: readonly string[];
  readonly names: Names;
  readonly mirror: boolean;
  readonly levels: number;
}

export const emptyForm = (mirror: boolean, levels: number): Form => ({
  cage: { positions: [], faces: [] },
  points: [],
  faces: [],
  names: new Map(),
  mirror,
  levels,
});

const NEW = "+";

const placeOf = (id: string) => {
  const [move = NEW, count = "0"] = id.split(".");

  return {
    move: move === NEW ? Number.POSITIVE_INFINITY : Number(move),
    count: Number(count),
  };
};

const byId = (a: string, b: string) => {
  const one = placeOf(a);
  const two = placeOf(b);

  return one.move === two.move ? one.count - two.count : one.move - two.move;
};

interface Unlabelled {
  readonly cage: typeof Cage.Type;
  readonly points: readonly (string | null)[];
  readonly names: Names;
  readonly mirror: boolean;
  readonly levels: number;
}

const cornerKey = (corners: readonly string[]) => corners.toSorted().join("|");

export interface Labelled {
  readonly form: Form;
  readonly movedTo: {
    readonly points: ReadonlyMap<number, number>;
    readonly faces: ReadonlyMap<number, number>;
  };
}

const sorted = (ids: readonly string[]) => {
  const order = ids
    .map((id, from) => ({ id, from }))
    .toSorted((a, b) => byId(a.id, b.id));

  return {
    ids: order.map(({ id }) => id),
    from: order.map(({ from }) => from),
    to: new Map(order.map(({ from }, to) => [from, to])),
  };
};

const nextFresh = (ids: readonly string[]) =>
  Math.max(
    0,
    ...ids.flatMap((id) => {
      const { move, count } = placeOf(id);

      return Number.isFinite(move) ? [] : [count + 1];
    })
  );

export const label = (before: Form, after: Unlabelled): Labelled => {
  let fresh = nextFresh(before.points);

  const points = sorted(
    after.points.map((id) => {
      if (id !== null) {
        return id;
      }

      fresh += 1;

      return `${NEW}.${fresh - 1}`;
    })
  );

  const pointAt = (old: number) => points.to.get(old) ?? 0;

  const known = new Map(
    before.cage.faces.map((face, index) => [
      cornerKey(face.map((vertex) => item(before.points, vertex))),
      item(before.faces, index),
    ])
  );

  let freshFaces = nextFresh(before.faces);

  const faceIds = after.cage.faces.map((face) => {
    const key = cornerKey(
      face.map((vertex) => item(points.ids, pointAt(vertex)))
    );

    const id = known.get(key);

    known.delete(key);

    if (id !== undefined) {
      return id;
    }

    freshFaces += 1;

    return `${NEW}.${freshFaces - 1}`;
  });

  const faces = sorted(faceIds);

  return {
    form: {
      cage: {
        positions: points.from.map((old) => item(after.cage.positions, old)),
        faces: faces.from.map((old) =>
          item(after.cage.faces, old).map(pointAt)
        ),
      },
      points: points.ids,
      faces: faces.ids,
      names: new Map(
        [...after.names].map(([name, entry]) => [
          name,
          { ...entry, vertices: entry.vertices.map(pointAt) },
        ])
      ),
      mirror: after.mirror,
      levels: after.levels,
    },
    movedTo: { points: points.to, faces: faces.to },
  };
};

const cornersOf = (form: Form, face: number) =>
  item(form.cage.faces, face).map((vertex) => item(form.points, vertex));

const partsOf = (form: Form, { kind, vertices, locked }: Named) => ({
  kind,
  locked,
  points: vertices.map((vertex) => item(form.points, vertex)),
});

const same = (a: Schema.Json | undefined, b: Schema.Json | undefined) =>
  JSON.stringify(a) === JSON.stringify(b);

interface Keyed {
  readonly points: ReadonlyMap<string, Vec3>;
  readonly faces: ReadonlyMap<string, readonly string[]>;
  readonly names: ReadonlyMap<string, typeof NamedParts.Type>;
}

const keyed = (form: Form): Keyed => ({
  points: new Map(
    form.points.map((id, vertex) => [id, item(form.cage.positions, vertex)])
  ),
  faces: new Map(form.faces.map((id, face) => [id, cornersOf(form, face)])),
  names: new Map(
    [...form.names].map(([name, entry]) => [name, partsOf(form, entry)])
  ),
});

const changes = <A extends Schema.Json>(
  before: ReadonlyMap<string, A>,
  after: ReadonlyMap<string, A>
) =>
  [...new Set([...before.keys(), ...after.keys()])].flatMap((id) => {
    const was = before.get(id) ?? null;
    const now = after.get(id) ?? null;

    return same(was, now) ? [] : [{ id, was, now }];
  });

export const diff = (before: Form, after: Form): typeof Patch.Type => {
  const one = keyed(before);
  const two = keyed(after);
  const { mirror, levels } = before;

  const parts = {
    points: changes(one.points, two.points),
    faces: changes(one.faces, two.faces),
    names: changes(one.names, two.names).map(({ id, was, now }) => ({
      name: id,
      was,
      now,
    })),
  };

  return mirror === after.mirror && levels === after.levels
    ? parts
    : {
        ...parts,
        settings: {
          was: { mirror, levels },
          now: { mirror: after.mirror, levels: after.levels },
        },
      };
};

export const invert = (patch: typeof Patch.Type): typeof Patch.Type => {
  const parts = {
    points: patch.points.map(({ id, was, now }) => ({
      id,
      was: now,
      now: was,
    })),
    faces: patch.faces.map(({ id, was, now }) => ({ id, was: now, now: was })),
    names: patch.names.map(({ name, was, now }) => ({
      name,
      was: now,
      now: was,
    })),
  };

  return patch.settings === undefined
    ? parts
    : {
        ...parts,
        settings: { was: patch.settings.now, now: patch.settings.was },
      };
};

export const number = (
  patch: typeof Patch.Type,
  move: number
): typeof Patch.Type => {
  const settled = (id: string) =>
    id.startsWith(`${NEW}.`) ? `${move}${id.slice(1)}` : id;

  const all = (ids: readonly string[] | null) =>
    ids === null ? null : ids.map(settled);

  const parts = (value: typeof NamedParts.Type | null) =>
    value === null ? null : { ...value, points: value.points.map(settled) };

  return {
    ...patch,
    points: patch.points.map((one) => ({ ...one, id: settled(one.id) })),
    faces: patch.faces.map(({ id, was, now }) => ({
      id: settled(id),
      was: all(was),
      now: all(now),
    })),
    names: patch.names.map(({ name, was, now }) => ({
      name,
      was: parts(was),
      now: parts(now),
    })),
  };
};

export interface Clash {
  readonly what: "point" | "face" | "name" | "settings";
  readonly id: string;
}

export interface Landed {
  readonly form: Form;
  readonly clashes: readonly Clash[];
}

const landed = <A extends Schema.Json>(
  held: ReadonlyMap<string, A>,
  wanted: readonly {
    readonly id: string;
    readonly was: A | null;
    readonly now: A | null;
  }[]
) => {
  const next = new Map(held);
  const clashes: string[] = [];

  for (const { id, was, now } of wanted) {
    if (!same(held.get(id) ?? null, was)) {
      clashes.push(id);
    }

    if (now === null) {
      next.delete(id);
    } else {
      next.set(id, now);
    }
  }

  return { next, clashes };
};

const clash =
  (what: Clash["what"]) =>
  (id: string): Clash => ({ what, id });

export const apply = (form: Form, patch: typeof Patch.Type): Landed => {
  const before = keyed(form);
  const points = landed(before.points, patch.points);
  const faces = landed(before.faces, patch.faces);

  const names = landed(
    before.names,
    patch.names.map(({ name, was, now }) => ({ id: name, was, now }))
  );

  const pointIds = [...points.next.keys()].toSorted(byId);
  const faceIds = [...faces.next.keys()].toSorted(byId);
  const index = new Map(pointIds.map((id, place) => [id, place]));
  const lost = new Set<string>();

  const placeAll = (ids: readonly string[]) =>
    ids.flatMap((id) => {
      const place = index.get(id);

      if (place === undefined) {
        lost.add(id);

        return [];
      }

      return [place];
    });

  const settingsClash =
    patch.settings !== undefined &&
    !same(patch.settings.was, { mirror: form.mirror, levels: form.levels });

  const { mirror, levels } = patch.settings?.now ?? form;

  const next: Form = {
    cage: {
      positions: pointIds.map((id): Vec3 => points.next.get(id) ?? [0, 0, 0]),
      faces: faceIds.map((id) => placeAll(faces.next.get(id) ?? [])),
    },
    points: pointIds,
    faces: faceIds,
    names: new Map(
      [...names.next]
        .toSorted(([a], [b]) => (a < b ? -1 : 1))
        .map(([name, { kind, locked, points: ids }]) => [
          name,
          { kind, locked, vertices: placeAll(ids) },
        ])
    ),
    mirror,
    levels,
  };

  return {
    form: next,
    clashes: [
      ...points.clashes.map(clash("point")),
      ...[...lost].map(clash("point")),
      ...faces.clashes.map(clash("face")),
      ...names.clashes.map(clash("name")),
      ...(settingsClash ? [clash("settings")("mirror")] : []),
    ],
  };
};

export const touched = (patch: typeof Patch.Type) => ({
  points: new Set(patch.points.map(({ id }) => id)),
  faces: new Set(patch.faces.map(({ id }) => id)),
  names: new Set(patch.names.map(({ name }) => name)),
  settings: patch.settings !== undefined,
});
