import { Schema } from "effect";

import type { Cage } from "./cage.js";
import type { Named, Names } from "./names.js";
import { Pulls, Skeleton } from "./skin.js";
import type { Weights } from "./skin.js";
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

export const MorphPoint = Schema.String.check(
  Schema.isPattern(/^(?:\+|[1-9]\d*)\.(?:0|[1-9]\d*)R?$/u)
).annotate({
  description:
    "A point's name. An R at the end means the same point on the mirrored side, the subject's right.",
});

const PartSettings = Schema.Struct({ mirror: Schema.Boolean });

const changeOf = <S extends Schema.Top>(value: S) => ({
  was: Schema.NullOr(value),
  now: Schema.NullOr(value),
});

export const Patch = Schema.Struct({
  points: Schema.Array(Schema.Struct({ id: PartId, ...changeOf(Vector) })),
  faces: Schema.Array(
    Schema.Struct({
      id: PartId,
      ...changeOf(Corners),
      part: Schema.optionalKey(Schema.String),
    })
  ),
  names: Schema.Array(
    Schema.Struct({ name: Schema.String, ...changeOf(NamedParts) })
  ),
  settings: Schema.optionalKey(Schema.Struct({ was: Settings, now: Settings })),
  morphs: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        madeOn: Schema.optionalKey(Schema.Natural),
        points: Schema.Array(
          Schema.Struct({ id: MorphPoint, ...changeOf(Vector) })
        ),
      })
    )
  ),
  skeleton: Schema.optionalKey(Schema.Struct(changeOf(Skeleton))),
  weights: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        part: Schema.NullOr(Schema.String),
        madeOn: Schema.optionalKey(Schema.Natural),
        points: Schema.Array(
          Schema.Struct({ id: MorphPoint, ...changeOf(Pulls) })
        ),
      })
    )
  ),
  parts: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ name: Schema.String, ...changeOf(PartSettings) })
    )
  ),
});

export interface Form {
  readonly cage: typeof Cage.Type;
  readonly points: readonly string[];
  readonly faces: readonly string[];
  readonly homes: readonly (string | null)[];
  readonly parts: ReadonlyMap<string, typeof PartSettings.Type>;
  readonly morphs: ReadonlyMap<string, ReadonlyMap<string, Vec3>>;
  readonly skeleton: typeof Skeleton.Type | null;
  readonly weights: ReadonlyMap<string | null, Weights>;
  readonly names: Names;
  readonly mirror: boolean;
  readonly levels: number;
}

export const emptyForm = (mirror: boolean, levels: number): Form => ({
  cage: { positions: [], faces: [] },
  points: [],
  faces: [],
  homes: [],
  parts: new Map(),
  morphs: new Map(),
  skeleton: null,
  weights: new Map(),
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

  const homes = new Map(
    before.faces.map((id, face) => [id, item(before.homes, face)])
  );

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
      homes: faces.ids.map((id) => homes.get(id) ?? null),
      parts: before.parts,
      morphs: before.morphs,
      skeleton: before.skeleton,
      weights: before.weights,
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
  points: vertices.map((vertex) => item(form.points, vertex)),
  locked,
});

const same = (a: Schema.Json | undefined, b: Schema.Json | undefined) =>
  JSON.stringify(a) === JSON.stringify(b);

interface Keyed {
  readonly points: ReadonlyMap<string, Vec3>;
  readonly faces: ReadonlyMap<string, readonly string[]>;
  readonly homes: ReadonlyMap<string, string | null>;
  readonly parts: ReadonlyMap<string, typeof PartSettings.Type>;
  readonly names: ReadonlyMap<string, typeof NamedParts.Type>;
}

const keyed = (form: Form): Keyed => ({
  points: new Map(
    form.points.map((id, vertex) => [id, item(form.cage.positions, vertex)])
  ),
  faces: new Map(form.faces.map((id, face) => [id, cornersOf(form, face)])),
  homes: new Map(form.faces.map((id, face) => [id, item(form.homes, face)])),
  parts: form.parts,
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

  const homeOf = (id: string) => two.homes.get(id) ?? one.homes.get(id) ?? null;

  const partChanges = changes(one.parts, two.parts).map(({ id, was, now }) => ({
    name: id,
    was,
    now,
  }));

  const parts: typeof Patch.Type = {
    points: changes(one.points, two.points),
    faces: changes(one.faces, two.faces).map((face) => {
      const part = homeOf(face.id);

      return part === null ? face : { ...face, part };
    }),
    names: changes(one.names, two.names).map(({ id, was, now }) => ({
      name: id,
      was,
      now,
    })),
  };

  const whole =
    partChanges.length === 0 ? parts : { ...parts, parts: partChanges };

  return mirror === after.mirror && levels === after.levels
    ? whole
    : {
        ...whole,
        settings: {
          was: { mirror, levels },
          now: { mirror: after.mirror, levels: after.levels },
        },
      };
};

const turned = <C extends { readonly was: unknown; readonly now: unknown }>(
  change: C
) => ({ ...change, was: change.now, now: change.was });

export const invert = (patch: typeof Patch.Type): typeof Patch.Type => {
  const parts: typeof Patch.Type = {
    points: patch.points.map(turned),
    faces: patch.faces.map(turned),
    names: patch.names.map(turned),
  };

  const settled =
    patch.parts === undefined
      ? parts
      : { ...parts, parts: patch.parts.map(turned) };

  const whole =
    patch.morphs === undefined
      ? settled
      : {
          ...settled,
          morphs: patch.morphs.map(({ name, points }) => ({
            name,
            points: points.map(turned),
          })),
        };

  const boned =
    patch.skeleton === undefined
      ? whole
      : { ...whole, skeleton: turned(patch.skeleton) };

  const weighted =
    patch.weights === undefined
      ? boned
      : {
          ...boned,
          weights: patch.weights.map(({ part, points }) => ({
            part,
            points: points.map(turned),
          })),
        };

  return patch.settings === undefined
    ? weighted
    : { ...weighted, settings: turned(patch.settings) };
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
    faces: patch.faces.map((face) => ({
      ...face,
      id: settled(face.id),
      was: all(face.was),
      now: all(face.now),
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

const landedIn = <Name, Value extends Schema.Json>(
  layers: Map<Name, ReadonlyMap<string, Value>>,
  name: Name,
  wanted: Parameters<typeof landed<Value>>[1]
) => {
  const held = landed(layers.get(name) ?? new Map<string, Value>(), wanted);

  if (held.next.size === 0) {
    layers.delete(name);
  } else {
    layers.set(name, held.next);
  }

  return held.clashes;
};

export const applyAll = (
  form: Form,
  patches: readonly (typeof Patch.Type)[]
): Landed => {
  const before = keyed(form);
  const homes = new Map(before.homes);
  const clashes: Clash[] = [];
  const lost = new Set<string>();
  const morphs = new Map(form.morphs);
  const weights = new Map(form.weights);
  let { skeleton } = form;
  let { points, faces, names, parts } = before;

  let settings: typeof Settings.Type = {
    mirror: form.mirror,
    levels: form.levels,
  };

  for (const patch of patches) {
    const landedPoints = landed(points, patch.points);
    const landedFaces = landed(faces, patch.faces);

    const landedNames = landed(
      names,
      patch.names.map(({ name, was, now }) => ({ id: name, was, now }))
    );

    const landedParts = landed(
      parts,
      (patch.parts ?? []).map(({ name, was, now }) => ({ id: name, was, now }))
    );

    points = landedPoints.next;
    faces = landedFaces.next;
    names = landedNames.next;
    parts = landedParts.next;

    for (const { id, now, part = null } of patch.faces) {
      if (now === null) {
        homes.delete(id);
      } else {
        homes.set(id, part);
      }

      for (const corner of now ?? []) {
        if (!points.has(corner)) {
          lost.add(corner);
        }
      }
    }

    clashes.push(
      ...landedPoints.clashes.map(clash("point")),
      ...landedFaces.clashes.map(clash("face")),
      ...landedNames.clashes.map(clash("name")),
      ...landedParts.clashes.map(clash("settings"))
    );

    const layers = [
      ...(patch.morphs ?? []).flatMap(({ name, points: offsets }) =>
        landedIn(morphs, name, offsets)
      ),
      ...(patch.weights ?? []).flatMap(({ part, points: pulled }) =>
        landedIn(weights, part, pulled)
      ),
    ];

    clashes.push(...layers.map(clash("name")));

    if (patch.skeleton !== undefined) {
      if (!same(patch.skeleton.was, skeleton)) {
        clashes.push(clash("settings")("skeleton"));
      }

      skeleton = patch.skeleton.now;
    }

    if (patch.settings !== undefined) {
      if (!same(patch.settings.was, settings)) {
        clashes.push(clash("settings")("mirror"));
      }

      settings = patch.settings.now;
    }
  }

  const pointIds = [...points.keys()].toSorted(byId);
  const faceIds = [...faces.keys()].toSorted(byId);
  const index = new Map(pointIds.map((id, place) => [id, place]));

  const placeAll = (ids: readonly string[]) =>
    ids.flatMap((id) => {
      const place = index.get(id);

      if (place === undefined) {
        lost.add(id);

        return [];
      }

      return [place];
    });

  const next: Form = {
    cage: {
      positions: pointIds.map((id): Vec3 => points.get(id) ?? [0, 0, 0]),
      faces: faceIds.map((id) => placeAll(faces.get(id) ?? [])),
    },
    points: pointIds,
    faces: faceIds,
    homes: faceIds.map((id) => homes.get(id) ?? null),
    parts: new Map([...parts].toSorted(([a], [b]) => (a < b ? -1 : 1))),
    morphs,
    skeleton,
    weights,
    names: new Map(
      [...names]
        .toSorted(([a], [b]) => (a < b ? -1 : 1))
        .map(([name, { kind, locked, points: ids }]) => [
          name,
          { kind, locked, vertices: placeAll(ids) },
        ])
    ),
    ...settings,
  };

  return {
    form: next,
    clashes: [...clashes, ...[...lost].map(clash("point"))],
  };
};

export const apply = (form: Form, patch: typeof Patch.Type): Landed =>
  applyAll(form, [patch]);

export const touched = (patch: typeof Patch.Type) => ({
  points: new Set(patch.points.map(({ id }) => id)),
  faces: new Set(patch.faces.map(({ id }) => id)),
  names: new Set(patch.names.map(({ name }) => name)),
  settings: patch.settings !== undefined,
});
