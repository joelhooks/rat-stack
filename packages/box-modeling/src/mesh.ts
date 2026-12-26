import { Effect, Option } from "effect";

import { topologyOf } from "./cage.js";
import type { Cage } from "./cage.js";
import type { boxPutMeshContract } from "./contracts.js";
import { CannotDo } from "./failures.js";
import type { Ledger } from "./ledger.js";
import { rebuild } from "./model.js";
import type { Model } from "./model.js";
import { fromPart } from "./part.js";
import { item } from "./vector.js";
import { Workbench } from "./workbench.js";

const refuse = (why: string) =>
  Effect.fail(new CannotDo({ move: "box_put_mesh", why }));

const missingPoint = Effect.fnUntraced(function* missingPoint(
  ledger: Ledger["Service"],
  id: string,
  others: number
) {
  const stamp = yield* ledger.facts.pipe(
    Effect.map(({ points }) => points[id]),
    Effect.orElseSucceed(() => null)
  );

  if (stamp?.gone !== true) {
    return yield* refuse(`there is no point ${id} here.`);
  }

  const who = stamp.by === ledger.agent ? "you" : stamp.by;
  const more = others === 0 ? "" : ` ${others} more in the file are gone too.`;

  return yield* refuse(
    `${who} removed point ${id} in version ${stamp.changed}.${more} Leave out what was removed, or mark a point \`new\` in the ids list, which puts it back.`
  );
});

const faultIn = (cage: typeof Cage.Type) => {
  const topology = topologyOf(cage);
  const used = new Set(cage.faces.flat());
  const loose = cage.positions.findIndex((_, vertex) => !used.has(vertex));

  const crowded = topology.edgeFaces.some((faces) => faces.length > 2);

  const turned = topology.edges.some(([a, b], edge) => {
    const beside = item(topology.edgeFaces, edge);

    const forward = beside.filter((id) => {
      const face = item(cage.faces, id);

      return item(face, (face.indexOf(a) + 1) % face.length) === b;
    });

    return beside.length === 2 && forward.length !== 1;
  });

  if (loose !== -1) {
    return `point ${loose} in the file belongs to no face.`;
  }

  if (crowded) {
    return "an edge in the file joins 3 or more faces.";
  }

  return turned
    ? "two neighbouring faces in the file face opposite ways."
    : undefined;
};

export const putMesh = Effect.fnUntraced(function* putMesh(
  input: (typeof boxPutMeshContract)["input"]["Type"]
) {
  const bench = yield* Workbench;
  const found = yield* bench.files.readModel(input.name);

  if (Option.isNone(found)) {
    return yield* refuse(`there is no saved model ${input.name}.`);
  }

  const { ids, version, rings, groups } = found.value;
  const madeOn = input.made_on ?? version;
  const { cage, names } = fromPart(found.value);

  return yield* bench.change(input.picture, (model: Model, _, { revision }) => {
    if (madeOn === undefined && bench.ledger.shared) {
      return refuse(
        "the file doesn't say which version it was made on. Give made_on, so nobody's later work is overwritten."
      );
    }

    if (madeOn !== undefined && madeOn > revision) {
      return refuse(`the model is only at version ${revision}.`);
    }

    const listed = ids ?? [];
    const place = new Map(model.points.map((id, vertex) => [id, vertex]));

    const [stranger, ...strangers] = listed.filter(
      (id) => id !== "new" && !place.has(id)
    );

    const fault = faultIn(cage);

    const doubled = listed.find(
      (id, at) => id !== "new" && listed.indexOf(id) !== at
    );

    if (ids === undefined || ids.length !== cage.positions.length) {
      return refuse(
        "the file needs an ids list with one entry for each point: its name here, or new."
      );
    }

    if (stranger !== undefined) {
      return missingPoint(bench.ledger, stranger, strangers.length);
    }

    if (doubled !== undefined) {
      return refuse(`${doubled} is in the ids list twice.`);
    }

    if (fault !== undefined) {
      return refuse(fault);
    }

    const { model: next } = rebuild(
      { ...model, names: new Map() },
      cage,
      ids.map((id) => place.get(id) ?? null)
    );

    const homes = new Map(next.points.map((id, vertex) => [id, vertex]));
    const added = ids.filter((id) => id === "new").length;
    const removed = model.points.length - (ids.length - added);
    let fresh = 0;

    const order = ids.map((id) => {
      if (id !== "new") {
        return homes.get(id) ?? 0;
      }

      fresh += 1;

      return homes.get(`+.${fresh - 1}`) ?? 0;
    });

    const kept = [...model.names].flatMap(([name, entry]) => {
      const unsaid = entry.kind === "ring" ? rings : groups;

      const vertices = entry.vertices.flatMap(
        (vertex) => homes.get(item(model.points, vertex)) ?? []
      );

      return unsaid === undefined && vertices.length > 0
        ? [[name, { ...entry, vertices }] as const]
        : [];
    });

    const staying = new Set([...kept.map(([name]) => name), ...names.keys()]);

    const dropped = [...model.names].flatMap(([name, { locked }]) =>
      staying.has(name) ? [] : [locked ? `${name} (it was locked)` : name]
    );

    const regrouped = [...names].flatMap(([name, { vertices }]) => {
      const was = model.names.get(name);
      const held = new Set(vertices.map((vertex) => item(order, vertex)));

      const same =
        was?.vertices.length === held.size &&
        was.vertices.every((vertex) =>
          held.has(homes.get(item(model.points, vertex)) ?? -1)
        );

      return was?.locked !== true || same
        ? []
        : [held.size === 0 ? `${name} (no points now)` : name];
    });

    return Effect.succeed({
      did: `Put in ${input.name}: ${added} points added, ${removed} removed, ${cage.faces.length} faces`,
      movesLocked: true,
      notes: [
        ...(dropped.length === 0
          ? []
          : [
              `This took away names the file doesn't have: ${dropped.join(", ")}. box_undo brings them back, if it is your very next move`,
            ]),
        ...(regrouped.length === 0
          ? []
          : [
              `This changed which points these locked names hold: ${regrouped.join(", ")}`,
            ]),
      ],
      alone: true,
      ...(madeOn === undefined ? undefined : { replaces: madeOn }),
      model: {
        ...next,
        names: new Map([
          ...kept,
          ...[...names].map(
            ([name, entry]) =>
              [
                name,
                {
                  ...entry,
                  locked: model.names.get(name)?.locked ?? entry.locked,
                  vertices: entry.vertices.map((vertex) => item(order, vertex)),
                },
              ] as const
          ),
        ]),
      },
    });
  });
});
