import type { Cage } from "./cage.js";
import { item } from "./vector.js";

export interface Named {
  readonly kind: "ring" | "group";
  readonly vertices: readonly number[];
  readonly locked: boolean;
}

export type Names = ReadonlyMap<string, Named>;

export const noNames: Names = new Map();

export interface Lost {
  readonly name: string;
  readonly count: number;
  readonly locked: boolean;
}

export const lockedPoints = (names: Names) =>
  new Set(
    [...names.values()].flatMap(({ locked, vertices }) =>
      locked ? [...vertices] : []
    )
  );

export const holdLocked = (
  names: Names,
  before: typeof Cage.Type,
  after: typeof Cage.Type
) => {
  const locked = lockedPoints(names);
  let held = 0;

  const positions = after.positions.map((point, vertex) => {
    if (!locked.has(vertex)) {
      return point;
    }

    const home = item(before.positions, vertex);

    const moved = home.some(
      (value, axis) => Math.abs(value - item(point, axis)) > 1e-9
    );

    held += moved ? 1 : 0;

    return home;
  });

  return { cage: { ...after, positions }, held };
};
