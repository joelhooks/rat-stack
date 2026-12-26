import { Effect } from "effect";

import { CENTRE, onCentre, positionOf } from "./cage.js";
import type { Topology } from "./cage.js";
import type { boxNameContract, boxSeamContract } from "./contracts.js";
import { CannotDo, SeamHeld } from "./failures.js";
import type { Model } from "./model.js";
import { chainOf, convert, verticesOf } from "./select.js";
import { distance, item } from "./vector.js";
import type { Vec3 } from "./vector.js";
import { Workbench } from "./workbench.js";
import type { Bench } from "./workbench.js";

export const name = Effect.fnUntraced(function* name(
  input: (typeof boxNameContract)["input"]["Type"]
) {
  const bench = yield* Workbench;

  return yield* bench.change(
    input.picture,
    Effect.fnUntraced(function* run(
      model: Model,
      topology: Topology,
      open: Bench
    ) {
      const known = model.names.get(input.name);
      const kind = input.as ?? known?.kind ?? "group";
      const locked = input.lock ?? known?.locked ?? false;

      const selected =
        input.on === undefined && known !== undefined
          ? { kind: "vertices" as const, ids: known.vertices }
          : yield* bench.pick(open, topology, input.on);

      const chain =
        kind === "ring" && input.on !== undefined
          ? chainOf(topology, convert(topology, selected, "edges").ids)
          : undefined;

      if (kind === "ring" && input.on !== undefined && chain === undefined) {
        return yield* new CannotDo({
          move: "box_name",
          why: "a ring has to be one unbroken loop.",
        });
      }

      const vertices = chain?.vertices ?? verticesOf(topology, selected);

      return {
        did: `Named ${vertices.length} points ${input.name}${locked ? " and locked them" : ""}`,
        model: {
          ...model,
          selected,
          names: new Map(model.names).set(input.name, {
            kind,
            vertices,
            locked,
          }),
        },
      };
    })
  );
});

const bestOrder = (
  points: readonly Vec3[],
  goals: readonly Vec3[],
  closed: boolean
) => {
  const size = points.length;
  const starts = points.map((_, place) => place);

  const orders = [1, -1].flatMap((way) =>
    (closed ? starts : [way === 1 ? 0 : size - 1]).map((start) =>
      goals.map((_, place) => (((start + way * place) % size) + size) % size)
    )
  );

  return orders
    .map((order) => ({
      order,
      gap: order.reduce(
        (total, id, place) =>
          total + distance(item(points, id), item(goals, place)) ** 2,
        0
      ),
    }))
    .toSorted((a, b) => a.gap - b.gap)[0]?.order;
};

export const halfSeam = (points: readonly Vec3[]) => {
  const start = points.findIndex((point, place) => {
    const next = item(points, (place + 1) % points.length);

    return onCentre(point) && next[0] > CENTRE;
  });

  const turned = points.map((_, place) =>
    item(points, (Math.max(0, start) + place) % points.length)
  );

  const end = turned.findIndex((point, place) => place > 0 && onCentre(point));

  return start === -1 || end === -1 ? undefined : turned.slice(0, end + 1);
};

export const seam = Effect.fnUntraced(function* seam(
  input: (typeof boxSeamContract)["input"]["Type"]
) {
  const bench = yield* Workbench;

  return yield* bench.change(
    input.picture,
    Effect.fnUntraced(function* run(
      model: Model,
      topology: Topology,
      open: Bench
    ) {
      const selected = yield* bench.pick(open, topology, input.on);
      const chain = chainOf(topology, convert(topology, selected, "edges").ids);

      if (chain === undefined) {
        return yield* new CannotDo({
          move: "box_seam",
          why: "it needs one unbroken loop.",
        });
      }

      const crosses = input.points.some(([x]) => x < -CENTRE);

      const goals =
        model.mirror && !chain.closed && crosses
          ? halfSeam(input.points)
          : input.points;

      if (goals === undefined || goals.length !== chain.vertices.length) {
        return yield* new CannotDo({
          move: "box_seam",
          why:
            goals === undefined
              ? "the seam has no points on the middle line to split at."
              : `the loop has ${chain.vertices.length} points and the seam needs ${goals.length}.`,
        });
      }

      const order = bestOrder(
        chain.vertices.map((vertex) => positionOf(model.cage, vertex)),
        goals,
        chain.closed
      );

      const vertices = (order ?? []).map((place) =>
        item(chain.vertices, place)
      );

      const elsewhere = [...model.names].find(
        ([other, entry]) =>
          entry.locked &&
          other !== input.name &&
          entry.vertices.some((vertex) => vertices.includes(vertex))
      );

      if (elsewhere !== undefined) {
        return yield* new SeamHeld({
          ring: elsewhere[0],
          points: vertices.length,
        });
      }

      const targets = new Map(
        vertices.map((vertex, place) => [vertex, item(goals, place)])
      );

      return {
        movesLocked: true,
        did: `Fitted ${vertices.length} points onto the ${input.name} seam`,
        furthest: Math.max(
          ...vertices.map((vertex, place) =>
            distance(positionOf(model.cage, vertex), item(goals, place))
          )
        ),
        model: {
          ...model,
          cage: {
            ...model.cage,
            positions: model.cage.positions.map(
              (point, vertex) => targets.get(vertex) ?? point
            ),
          },
          selected,
          names: new Map(model.names).set(input.name, {
            kind: model.names.get(input.name)?.kind ?? ("ring" as const),
            vertices,
            locked: input.lock ?? true,
          }),
        },
      };
    })
  );
});
