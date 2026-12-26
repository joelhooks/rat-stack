import { emptyModel } from "./model.js";
import type { Model } from "./model.js";
import { bothSides, morphed, morphName, settledOffsets } from "./morph.js";
import type { Mix } from "./morph.js";
import type { Named } from "./names.js";
import { lockedPoints } from "./names.js";
import { diff } from "./patch.js";
import type { Form, Patch } from "./patch.js";
import { bent, settledWeights } from "./skin.js";
import type { movesOf, Pulls } from "./skin.js";
import { distance, fine, item, mirrorX } from "./vector.js";
import type { Vec3 } from "./vector.js";

const STILL: Vec3 = [0, 0, 0];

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

const cutOut = (whole: Model, part: string | null): Model => {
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

const pieces = new WeakMap<Model, Map<string | null, Model>>();

export const pieceOf = (whole: Model, part: string | null): Model => {
  const made = pieces.get(whole) ?? new Map<string | null, Model>();
  const piece = made.get(part) ?? cutOut(whole, part);

  made.set(part, piece);
  pieces.set(whole, made);

  return piece;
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

const layersOf = (whole: Form, part: string | null) =>
  [...whole.morphs].filter(([name]) =>
    part === null ? !name.includes("/") : name.startsWith(prefixOf(part))
  );

export const hasLayers = (whole: Form, part: string | null) =>
  whole.weights.has(part) || layersOf(whole, part).length > 0;

export const exactSpot = (point: Vec3) => point.join(",");

const madeReal = (
  whole: Form,
  part: string | null,
  before: Model,
  patch: typeof Patch.Type
): Pick<typeof Patch.Type, "morphs" | "weights"> => {
  const both = bothSides(before);

  const across = new Map(
    before.points.map((id, vertex) => [
      exactSpot(mirrorX(item(before.cage.positions, vertex))),
      `${id}R`,
    ])
  );

  const real = patch.points.flatMap(({ id, was, now }) => {
    const twin =
      was === null && now !== null ? across.get(exactSpot(now)) : undefined;

    return twin === undefined ? [] : [{ id, twin }];
  });

  const morphs = layersOf(whole, part).map(([name, stored]) => {
    const settled = settledOffsets(both, stored);

    return {
      name,
      points: real.flatMap(({ id, twin }) => {
        const old = stored.get(twin);
        const now = settled.get(twin) ?? STILL;

        return [
          ...(old === undefined ? [] : [{ id: twin, was: old, now: null }]),
          { id, was: null, now },
        ];
      }),
    };
  });

  const held = whole.weights.get(part);
  const settled = held === undefined ? undefined : settledWeights(both, held);

  const pulled = real.flatMap(({ id, twin }) => {
    const old = held?.get(twin);
    const now = settled?.get(twin);

    return [
      ...(old === undefined ? [] : [{ id: twin, was: old, now: null }]),
      ...(now === undefined ? [] : [{ id, was: null, now }]),
    ];
  });

  return {
    ...(morphs.length === 0 ? undefined : { morphs }),
    ...(pulled.length === 0
      ? undefined
      : { weights: [{ part, points: pulled }] }),
  };
};

export const dressed = (
  patch: typeof Patch.Type,
  part: string | null,
  mirror: boolean,
  skin: ReadonlyMap<string, typeof Pulls.Type> | undefined
): typeof Patch.Type => {
  const points = patch.points.flatMap(({ id, now }) => {
    if (now === null) {
      return [];
    }

    const own = skin?.get(exactSpot(now));

    const twin =
      mirror && now[0] > 1e-7 ? skin?.get(exactSpot(mirrorX(now))) : undefined;

    return [
      ...(own === undefined ? [] : [{ id, was: null, now: own }]),
      ...(twin === undefined ? [] : [{ id: `${id}R`, was: null, now: twin }]),
    ];
  });

  return points.length === 0
    ? patch
    : { ...patch, weights: [{ part, points }] };
};

export const pieceChange = (
  whole: Model,
  part: string | null,
  before: Model,
  after: Model,
  alone = false
): typeof Patch.Type => {
  const plain = diff(before, after);

  const change =
    before.mirror && !after.mirror
      ? { ...plain, ...madeReal(whole, part, before, plain) }
      : plain;

  const mates = alone ? [] : seamTwins(whole, part, plain);

  if (part === null) {
    return whole.parts.size === 0
      ? change
      : {
          ...change,
          points: [...change.points, ...mates],
        };
  }

  const { settings: _, ...parts } = change;
  const known = whole.parts.get(part);

  const lifted = {
    ...parts,
    points: [...change.points, ...mates],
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

export type Moves = ReturnType<typeof movesOf>;

export const posed = (
  whole: Model,
  part: string | null,
  shown: Model,
  moves: Moves | undefined
): Model => {
  const stored = whole.weights.get(part);

  return moves === undefined || stored === undefined
    ? shown
    : {
        ...shown,
        cage: {
          ...shown.cage,
          positions: bent(
            shown.cage.positions,
            shown.points,
            settledWeights(bothSides(pieceOf(whole, part)), stored),
            moves
          ),
        },
      };
};

export const weightGaps = (whole: Model, part: string) => {
  const weightsOf = (one: string) =>
    settledWeights(
      bothSides(pieceOf(whole, one)),
      whole.weights.get(one) ?? new Map<string, typeof Pulls.Type>()
    );

  const mine = weightsOf(part);
  const spots = seamSpots(whole, part);

  return [...whole.parts.keys()].flatMap((other) => {
    if (other === part || mine.size === 0) {
      return [];
    }

    const theirs = weightsOf(other);
    const facing = seamSpots(whole, other);

    const apart = [...spots].filter(([spot, id]) => {
      const there = facing.get(spot);
      const own = new Map(mine.get(id));
      const next = there === undefined ? undefined : theirs.get(there);

      return (
        there !== undefined &&
        (next === undefined ||
          next.length !== own.size ||
          next.some(
            ([joint, share]) => Math.abs((own.get(joint) ?? 0) - share) > 1e-6
          ))
      );
    }).length;

    return apart === 0
      ? []
      : [{ with: other, points: apart, theyHaveIt: theirs.size > 0 }];
  });
};

interface Source {
  readonly part: string | null;
  readonly id: string;
}

export const pullsOf = (
  whole: Model,
  sources: readonly Source[],
  joint: string
): readonly number[] => {
  const known = new Map(
    [...whole.weights].map(([part, stored]) => [
      part,
      settledWeights(bothSides(pieceOf(whole, part)), stored),
    ])
  );

  return sources.map(
    ({ part, id }) =>
      known
        .get(part)
        ?.get(id)
        ?.find(([name]) => name === joint)?.[1] ?? 0
  );
};

export const joined = (
  whole: Model,
  mix: Mix = {},
  only?: readonly string[],
  moves?: Moves
) => {
  const positions: Vec3[] = [];
  const sources: Source[] = [];
  const faces: (readonly number[])[] = [];
  const met = new Map<string, number>();
  const names = new Map<string, Named>();

  const shown = [null, ...whole.parts.keys()].filter(
    (part) => only === undefined || (part !== null && only.includes(part))
  );

  for (const part of shown) {
    const piece = pieceOf(whole, part);
    const { twins } = bothSides(piece);

    const { cage, points } = posed(
      whole,
      part,
      morphed(whole, part, piece, mix),
      moves
    );

    const seams = new Set(
      [...lockedPoints(piece.names)].flatMap((vertex) => [
        vertex,
        twins.get(vertex) ?? vertex,
      ])
    );

    const homes = cage.positions.map((point, vertex) => {
      const key = spotKey(point);
      const known = seams.has(vertex) ? met.get(key) : undefined;

      if (known !== undefined) {
        return known;
      }

      positions.push(point);
      sources.push({ part, id: item(points, vertex) });

      if (seams.has(vertex)) {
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

  const model: Model = {
    ...emptyModel(false, whole.levels),
    cage: { positions, faces },
    names,
  };

  return { model, sources };
};

export const assembled = (...given: Parameters<typeof joined>) =>
  joined(...given).model;

const seamSpots = (whole: Model, part: string) => {
  const piece = pieceOf(whole, part);
  const { cage, points, twins } = bothSides(piece);

  return new Map(
    [...lockedPoints(piece.names)]
      .flatMap((vertex) => [vertex, twins.get(vertex) ?? vertex])
      .map((vertex) => [
        spotKey(item(cage.positions, vertex)),
        item(points, vertex),
      ])
  );
};

export const morphGaps = (whole: Model) => {
  const parts = [...whole.parts.keys()];
  const spots = new Map(parts.map((part) => [part, seamSpots(whole, part)]));

  const offsetsOf = (part: string, morph: string) =>
    settledOffsets(
      bothSides(pieceOf(whole, part)),
      whole.morphs.get(morphName(part, morph)) ?? new Map<string, Vec3>()
    );

  return (part: string, morph: string) => {
    const mine = offsetsOf(part, morph);

    return parts.flatMap((other) => {
      if (other === part) {
        return [];
      }

      const theirs = offsetsOf(other, morph);

      const gaps = [...(spots.get(part) ?? [])].flatMap(([spot, id]) => {
        const facing = spots.get(other)?.get(spot);

        return facing === undefined
          ? []
          : [
              distance(
                mine.get(id) ?? [0, 0, 0],
                theirs.get(facing) ?? [0, 0, 0]
              ),
            ];
      });

      const theyHaveIt = whole.morphs.has(morphName(other, morph));
      const mm = fine(Math.max(0, ...gaps));

      return gaps.length === 0 || (mm === 0 && !theyHaveIt)
        ? []
        : [{ with: other, mm, theyHaveIt }];
    });
  };
};
