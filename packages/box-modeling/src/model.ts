import { compactWith, onCentre, positionOf } from "./cage.js";
import type { Cage } from "./cage.js";
import type { Edited } from "./engine.js";
import type { Lost, Named } from "./names.js";
import { emptyForm, label } from "./patch.js";
import type { Form } from "./patch.js";
import { nothing } from "./select.js";
import type { Selected } from "./select.js";
import { distance, item } from "./vector.js";

export interface Model extends Form {
  readonly selected: Selected;
}

export type Origins = readonly (number | null)[];

export const emptyModel = (mirror: boolean, levels: number): Model => ({
  ...emptyForm(mirror, levels),
  selected: nothing,
});

export const sameOrigins = (count: number, total: number): Origins =>
  Array.from({ length: total }, (_, vertex) =>
    vertex < count ? vertex : null
  );

export interface Rebuilt {
  readonly model: Model;
  readonly lost: readonly Lost[];
}

export const rebuild = (
  before: Model,
  cage: typeof Cage.Type,
  origins: Origins,
  selected: Selected = nothing
): Rebuilt => {
  const { cage: whole, renamed } = compactWith(cage);
  const kept = [...renamed.keys()].map((vertex) => item(origins, vertex));

  const homes = new Map(
    kept.flatMap((origin, vertex) =>
      origin === null ? [] : [[origin, vertex] as const]
    )
  );

  const lost: Lost[] = [];
  const names = new Map<string, Named>();

  for (const [name, entry] of before.names) {
    const vertices = entry.vertices.flatMap((vertex) => {
      const home = homes.get(vertex);

      return home === undefined ? [] : [home];
    });

    if (vertices.length < entry.vertices.length) {
      lost.push({
        name,
        count: entry.vertices.length - vertices.length,
        locked: entry.locked,
      });
    }

    if (vertices.length > 0) {
      names.set(name, { ...entry, vertices });
    }
  }

  const { form, movedTo } = label(before, {
    cage: whole,
    points: kept.map((origin) =>
      origin === null ? null : item(before.points, origin)
    ),
    names,
    mirror: before.mirror,
    levels: before.levels,
  });

  const follow = (id: number) => {
    if (selected.kind === "faces") {
      return movedTo.faces.get(id);
    }

    const vertex = renamed.get(id);

    return vertex === undefined ? undefined : movedTo.points.get(vertex);
  };

  return {
    model: {
      ...form,
      selected: {
        kind: selected.kind,
        ids: selected.ids.flatMap((id) => {
          const next = follow(id);

          return next === undefined ? [] : [next];
        }),
      },
    },
    lost,
  };
};

const settled = (cage: typeof Cage.Type): typeof Cage.Type => ({
  ...cage,
  positions: cage.positions.map((point) =>
    onCentre(point) || point[0] < 0 ? [0, point[1], point[2]] : point
  ),
});

export const absorb = (
  before: Model,
  edited: typeof Edited.Type,
  show: "faces" | "vertices"
): Rebuilt => {
  const cage = before.mirror ? settled(edited.cage) : edited.cage;

  const keep = cage.faces.map(
    (face) =>
      !before.mirror ||
      !face.every((vertex) => onCentre(positionOf(cage, vertex)))
  );

  const places = new Map<number, number>();

  for (const [face, kept] of keep.entries()) {
    if (kept) {
      places.set(face, places.size);
    }
  }

  const exact: typeof Cage.Type = {
    positions: cage.positions.map((point, vertex) => {
      const origin = item(edited.origins, vertex);

      const old =
        origin === null ? undefined : item(before.cage.positions, origin);

      return old !== undefined && distance(old, point) < 1e-3 ? old : point;
    }),
    faces: cage.faces.filter((_, face) => item(keep, face)),
  };

  return rebuild(
    before,
    exact,
    edited.origins,
    show === "faces"
      ? {
          kind: "faces",
          ids: edited.faces.flatMap((face) => {
            const place = places.get(face);

            return place === undefined ? [] : [place];
          }),
        }
      : { kind: "vertices", ids: edited.vertices }
  );
};
