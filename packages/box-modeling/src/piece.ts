import { mirrored } from "./cage.js";
import type { Cage } from "./cage.js";
import { emptyModel } from "./model.js";
import type { Model } from "./model.js";
import type { Named } from "./names.js";
import { lockedPoints } from "./names.js";
import { diff } from "./patch.js";
import type { Form, Patch } from "./patch.js";
import { item, mirrorX } from "./vector.js";
import type { Vec3 } from "./vector.js";

const prefixOf = (part: string | null) => (part === null ? "" : `${part}/`);

const ownName = (form: Form, part: string | null, name: string) => {
  if (part !== null) {
    return name.startsWith(prefixOf(part))
      ? name.slice(prefixOf(part).length)
      : undefined;
  }

  return [...form.parts.keys()].some((one) => name.startsWith(prefixOf(one)))
    ? undefined
    : name;
};

export const pieceOf = (whole: Model, part: string | null): Model => {
  if (whole.parts.size === 0 && part === null) {
    return whole;
  }

  const faces = whole.homes.flatMap((home, face) =>
    home === part ? [face] : []
  );

  const vertices = [
    ...new Set(faces.flatMap((face) => [...item(whole.cage.faces, face)])),
  ].toSorted((a, b) => a - b);

  const place = new Map(vertices.map((vertex, index) => [vertex, index]));
  const facePlace = new Map(faces.map((face, index) => [face, index]));

  const inside = (ids: readonly number[]) =>
    ids.flatMap((vertex) => {
      const index = place.get(vertex);

      return index === undefined ? [] : [index];
    });

  const names = new Map<string, Named>();

  for (const [name, entry] of whole.names) {
    const own = ownName(whole, part, name);

    if (own !== undefined) {
      names.set(own, { ...entry, vertices: inside(entry.vertices) });
    }
  }

  return {
    ...emptyModel(
      part === null ? whole.mirror : (whole.parts.get(part)?.mirror ?? false),
      whole.levels
    ),
    cage: {
      positions: vertices.map((vertex) => item(whole.cage.positions, vertex)),
      faces: faces.map((face) => inside(item(whole.cage.faces, face))),
    },
    points: vertices.map((vertex) => item(whole.points, vertex)),
    faces: faces.map((face) => item(whole.faces, face)),
    homes: faces.map(() => null),
    names,
    selected:
      whole.selected.kind === "edges"
        ? { kind: "edges", ids: [] }
        : {
            kind: whole.selected.kind,
            ids: whole.selected.ids.flatMap((id) => {
              const index = (
                whole.selected.kind === "faces" ? facePlace : place
              ).get(id);

              return index === undefined ? [] : [index];
            }),
          },
  };
};

const spotKey = (point: Vec3) =>
  point.map((value) => Math.round(value * 1e4)).join(",");

const lockedByPart = (whole: Form) => {
  const locked = lockedPoints(whole.names);
  const homes = new Map<number, string | null>();

  for (const [id, face] of whole.cage.faces.entries()) {
    for (const vertex of face) {
      if (locked.has(vertex)) {
        homes.set(vertex, item(whole.homes, id));
      }
    }
  }

  return homes;
};

const isMirrored = (whole: Form, part: string | null) =>
  part === null ? whole.mirror : whole.parts.get(part)?.mirror === true;

const seamTwins = (
  whole: Form,
  part: string | null,
  patch: typeof Patch.Type
): (typeof Patch.Type)["points"] => {
  const locked = lockedByPart(whole);
  const place = new Map(whole.points.map((id, vertex) => [id, vertex]));
  const straight = new Map<string, Vec3>();
  const across = new Map<string, Vec3>();

  for (const { id, was, now } of patch.points) {
    if (locked.has(place.get(id) ?? -1) && was !== null && now !== null) {
      straight.set(spotKey(was), now);
      across.set(spotKey(mirrorX(was)), mirrorX(now));
    }
  }

  return [...locked].flatMap(([vertex, home]) => {
    const was = item(whole.cage.positions, vertex);
    const key = spotKey(was);
    const mirrors = isMirrored(whole, part) || isMirrored(whole, home);
    const now = straight.get(key) ?? (mirrors ? across.get(key) : undefined);

    return home === part || now === undefined
      ? []
      : [{ id: item(whole.points, vertex), was, now }];
  });
};

export const seamMates = (whole: Form, points: readonly string[]) => {
  const asked = new Set(points);

  const spots = new Set(
    whole.points.flatMap((id, vertex) => {
      const spot = item(whole.cage.positions, vertex);

      return asked.has(id) ? [spotKey(spot), spotKey(mirrorX(spot))] : [];
    })
  );

  return [
    ...points,
    ...[...lockedPoints(whole.names)].flatMap((vertex) => {
      const id = item(whole.points, vertex);

      return !asked.has(id) &&
        spots.has(spotKey(item(whole.cage.positions, vertex)))
        ? [id]
        : [];
    }),
  ];
};

export const pieceChange = (
  whole: Model,
  part: string | null,
  before: Model,
  after: Model
): typeof Patch.Type => {
  const change = diff(before, after);

  if (part === null) {
    return whole.parts.size === 0
      ? change
      : {
          ...change,
          points: [...change.points, ...seamTwins(whole, part, change)],
        };
  }

  const { settings: _, ...parts } = change;
  const known = whole.parts.get(part);

  const lifted = {
    ...parts,
    points: [...change.points, ...seamTwins(whole, part, change)],
    faces: change.faces.map((face) => ({ ...face, part })),
    names: change.names.map(({ name, ...entry }) => ({
      ...entry,
      name: `${prefixOf(part)}${name}`,
    })),
  };

  return known?.mirror === after.mirror
    ? lifted
    : {
        ...lifted,
        parts: [
          { name: part, was: known ?? null, now: { mirror: after.mirror } },
        ],
      };
};

export const assembled = (whole: Model): Model => {
  const positions: Vec3[] = [];
  const faces: (readonly number[])[] = [];
  const met = new Map<string, number>();
  const names = new Map<string, Named>();

  for (const part of [null, ...whole.parts.keys()]) {
    const piece = pieceOf(whole, part);
    const locked = lockedPoints(piece.names);

    const seams = new Set(
      [...locked].flatMap((vertex) => {
        const spot = item(piece.cage.positions, vertex);

        return piece.mirror
          ? [spotKey(spot), spotKey(mirrorX(spot))]
          : [spotKey(spot)];
      })
    );

    const cage: typeof Cage.Type = piece.mirror
      ? mirrored(piece.cage)
      : piece.cage;

    const homes = cage.positions.map((point) => {
      const key = spotKey(point);
      const known = seams.has(key) ? met.get(key) : undefined;

      if (known !== undefined) {
        return known;
      }

      positions.push(point);

      if (seams.has(key)) {
        met.set(key, positions.length - 1);
      }

      return positions.length - 1;
    });

    faces.push(
      ...cage.faces.map((face) => face.map((vertex) => item(homes, vertex)))
    );

    for (const [name, entry] of piece.names) {
      if (entry.kind === "ring" && !names.has(name)) {
        names.set(name, {
          ...entry,
          vertices: entry.vertices.map((vertex) => item(homes, vertex)),
        });
      }
    }
  }

  return {
    ...emptyModel(false, whole.levels),
    cage: { positions, faces },
    names,
  };
};
