import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Path,
  Result,
  Schema,
} from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { topologyOf } from "../src/cage.js";
import { EngineMove, ModelEngine } from "../src/engine.js";
import { fakeEngine } from "../src/fake.js";
import { Ledger, ledgerLayer } from "../src/ledger.js";
import type { LandedMove } from "../src/ledger.js";
import { absorb, emptyModel, rebuild, sameOrigins } from "../src/model.js";
import type { Model } from "../src/model.js";
import { apply, diff, emptyForm, invert } from "../src/patch.js";
import type { Form } from "../src/patch.js";
import { readsOf } from "../src/reads.js";
import { BuiltOn } from "../src/refusals.js";
import { build, Primitive } from "../src/shapes.js";
import { moveVertices } from "../src/transform.js";
import { item } from "../src/vector.js";

const Turn = Schema.Struct({
  agent: Schema.Literals([0, 1, 2]),
  does: Schema.Literals([
    "look",
    "move",
    "face",
    "extrude",
    "delete",
    "delete",
    "sew",
    "undo",
    "undo",
    "undo",
  ]),
  looksFirst: Schema.Boolean,
  part: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 400 })),
  by: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 })),
});

const turns = Arbitrary.array(Arbitrary.schema(Turn), {
  minLength: 4,
  maxLength: 30,
});

const start = rebuild(
  emptyModel(false, 0),
  build(
    Primitive.cases.Box.make({
      size: { x: 8, y: 4, z: 4 },
      segments: { x: 2, y: 1, z: 1 },
    })
  ),
  sameOrigins(0, 12)
).model;

const plain = ({ cage, points, faces, names }: Form) =>
  JSON.stringify({ cage, points, faces, names: [...names] });

const fold = (form: Form, moves: readonly LandedMove[]) => {
  let now = form;

  for (const { patch } of moves) {
    const landed = apply(now, patch);

    expect(landed.clashes).toEqual([]);
    now = landed.form;
  }

  return now;
};

const edited = Effect.fnUntraced(function* edited(
  model: Model,
  { does, part, by }: typeof Turn.Type
) {
  const engine = yield* ModelEngine;
  const topology = topologyOf(model.cage);
  const { positions, faces } = model.cage;
  const face = part % faces.length;

  if (does === "sew") {
    const corners = [0, 3, 7].map((step) => (part + step) % positions.length);

    return new Set(corners).size === 3
      ? rebuild(
          model,
          { positions, faces: [...faces, corners] },
          sameOrigins(positions.length, positions.length)
        ).model
      : model;
  }

  if (does === "extrude" || does === "delete") {
    const move =
      does === "extrude"
        ? EngineMove.cases.ExtrudeFaces.make({ faces: [face] })
        : EngineMove.cases.DeleteFaces.make({ faces: [face] });

    const made = absorb(model, yield* engine.edit(model.cage, move), "faces");

    return does === "delete"
      ? made.model
      : {
          ...made.model,
          cage: moveVertices(
            topologyOf(made.model.cage),
            made.model.selected.ids.flatMap((id) => [
              ...item(made.model.cage.faces, id),
            ]),
            { by: { z: by } },
            false
          ).cage,
        };
  }

  const vertices =
    does === "move" ? [part % positions.length] : [...item(faces, face)];

  return {
    ...model,
    cage: moveVertices(topology, vertices, { by: { x: by } }, false).cage,
  };
});

interface Agent {
  readonly ledger: Ledger["Service"];
  form: Form;
  revision: number;
  position: number;
  readonly mine: LandedMove[];
}

const openAgents = (file: string) =>
  Effect.forEach(["ann", "bea", "cyd"], (agent) =>
    Layer.build(ledgerLayer({ file, model: "m", agent })).pipe(
      Effect.map((context): Agent => ({
        ledger: Context.get(context, Ledger),
        form: emptyForm(false, 0),
        revision: 0,
        position: 0,
        mine: [],
      }))
    )
  );

const look = Effect.fnUntraced(function* look(agent: Agent) {
  const { moves, position } = yield* agent.ledger.since(agent.position);

  agent.form = fold(agent.form, moves);
  agent.revision = moves.at(-1)?.revision ?? agent.revision;
  agent.position = position;

  return moves;
});

const all = { points: [], faces: [], names: [] };

it.effect.prop(
  "moves made on old versions land only when they touch nothing newer, and the model never breaks",
  [turns],
  ([history]) =>
    // oxlint-disable-next-line eslint/complexity -- One turn of a history, read top to bottom: what each agent does, what must be refused, and what must still hold.
    Effect.gen(function* race() {
      const files = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const folder = yield* files.makeTempDirectoryScoped();
      const agents = yield* openAgents(path.join(folder, "model.sqlite"));
      const first = item(agents, 0);

      yield* first.ledger.commit({
        base: 0,
        did: "start",
        patch: diff(emptyForm(false, 0), start),
        reads: all,
        undoes: null,
        place: null,
      });
      // oxlint-disable-next-line unicorn/no-array-method-this-argument -- Effect.forEach is the Effect combinator, not Array#forEach with a thisArg.
      yield* Effect.forEach(agents, look);

      const truth = new Map<string, { value: string; owners: number[] }>();
      let head = 1;

      for (const [id, value] of Object.entries(valuesOf(first.form))) {
        truth.set(id, { value, owners: [1] });
      }

      let live = [{ agent: -1, revision: 1 }];

      for (const turn of history) {
        const agent = item(agents, turn.agent);

        if (turn.looksFirst || turn.does === "look") {
          yield* look(agent);
        }

        if (turn.does !== "look" && agent.form.cage.faces.length > 1) {
          const undone = turn.does === "undo" ? agent.mine.at(-1) : undefined;

          if (turn.does !== "undo" || undone !== undefined) {
            const base: Model = {
              ...agent.form,
              selected: { kind: "vertices", ids: [] },
            };

            const patch =
              undone === undefined
                ? diff(base, yield* edited(base, turn))
                : invert(undone.patch);

            const result = yield* Effect.result(
              agent.ledger.commit({
                base: agent.revision,
                did: turn.does,
                patch,
                reads:
                  undone === undefined ? readsOf(base, null, patch, []) : all,
                undoes: undone?.revision ?? null,
                place: null,
              })
            );

            const stamped = [
              ...patch.points.map(({ id, was }) => ({ id, was })),
              ...patch.faces.map(({ id, was }) => ({ id: `f${id}`, was })),
            ].filter(({ id }) => !id.includes("+."));

            const untouched = stamped.every(
              ({ id, was }) =>
                (truth.get(id)?.value ?? "null") === JSON.stringify(was)
            );

            if (Result.isSuccess(result)) {
              head += 1;
              expect(result.success).toBe(head);
              expect(untouched).toBe(true);

              const moves = yield* look(agent);
              const landed = moves.at(-1);

              if (landed === undefined) {
                return expect.unreachable("a landed move should be readable");
              }

              if (undone === undefined) {
                agent.mine.push(landed);
                live.push({ agent: turn.agent, revision: head });
              } else {
                agent.mine.pop();
                live = live.filter(
                  ({ revision }) => revision !== undone.revision
                );
              }

              const values = valuesOf(agent.form);

              for (const id of [
                ...landed.patch.points.map((one) => one.id),
                ...landed.patch.faces.map((one) => `f${one.id}`),
              ]) {
                truth.set(id, {
                  value: values[id] ?? "null",
                  owners: [...(truth.get(id)?.owners ?? []), head],
                });
              }
            } else {
              expect(["StaleRevision", "BuiltOn"]).toContain(
                result.failure._tag
              );

              const upToDate =
                undone === undefined
                  ? agent.revision === head
                  : live.at(-1)?.revision === undone.revision;

              const onGoneGround = patch.faces
                .flatMap(({ now }) => now ?? [])
                .some((id) => truth.get(id)?.value === "null");

              expect(upToDate && !onGoneGround).toBe(false);
            }
          }
        }
      }

      // oxlint-disable-next-line unicorn/no-array-method-this-argument -- Effect.forEach is the Effect combinator, not Array#forEach with a thisArg.
      yield* Effect.forEach(agents, look);

      const [one, two, three] = agents.map(({ form }) => plain(form));

      expect(two).toBe(one);
      expect(three).toBe(one);

      const last = item(agents, 0).form;

      for (const face of last.cage.faces) {
        expect(new Set(face).size).toBe(face.length);
        expect(face.length).toBeGreaterThanOrEqual(3);
      }

      return yield* Effect.void;
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(NodeServices.layer, fakeEngine().layer))
    ),
  { arbitrary: { runs: 20, size: 30 } }
);

const valuesOf = ({ cage, points, faces }: Form): Record<string, string> =>
  Object.fromEntries<string>([
    ...points.map((id, vertex): [string, string] => [
      id,
      JSON.stringify(item(cage.positions, vertex)),
    ]),
    ...faces.map((id, face): [string, string] => [
      `f${id}`,
      JSON.stringify(
        item(cage.faces, face).map((vertex) => item(points, vertex))
      ),
    ]),
  ]);

const inOneFile = Effect.fnUntraced(
  function* threeAgents<A, E>(
    story: (
      agents: readonly Agent[]
    ) => Effect.Effect<A, E, ModelEngine | FileSystem.FileSystem>
  ) {
    const files = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const folder = yield* files.makeTempDirectoryScoped();
    const agents = yield* openAgents(path.join(folder, "model.sqlite"));

    yield* item(agents, 0).ledger.commit({
      base: 0,
      did: "start",
      patch: diff(emptyForm(false, 0), start),
      reads: all,
      undoes: null,
      place: null,
    });
    // oxlint-disable-next-line unicorn/no-array-method-this-argument -- Effect.forEach is the Effect combinator, not Array#forEach with a thisArg.
    yield* Effect.forEach(agents, (agent) => look(agent));

    return yield* story(agents);
  },
  Effect.scoped,
  Effect.provide(Layer.merge(NodeServices.layer, fakeEngine().layer))
);

const send = Effect.fnUntraced(function* send(
  agent: Agent,
  patch: LandedMove["patch"],
  undoes: number | null
) {
  const base: Model = {
    ...agent.form,
    selected: { kind: "vertices", ids: [] },
  };

  const result = yield* Effect.result(
    agent.ledger.commit({
      base: agent.revision,
      did: "a move",
      patch,
      reads: undoes === null ? readsOf(base, null, patch, []) : all,
      undoes,
      place: null,
    })
  );

  const moves = yield* look(agent);

  return { result, landed: moves.at(-1) };
});

const outcomeOf = <A, E>(result: Result.Result<A, E>) =>
  Result.isFailure(result) ? result.failure : "landed";

it.effect(
  "a point someone has since built a face on can't be undone away",
  () =>
    inOneFile((agents) =>
      Effect.gen(function* builtOnMyPoint() {
        const ann = item(agents, 0);
        const bea = item(agents, 1);

        const made = yield* edited(
          { ...ann.form, selected: { kind: "vertices", ids: [] } },
          { agent: 0, does: "extrude", looksFirst: false, part: 0, by: 3 }
        );

        const { landed } = yield* send(ann, diff(ann.form, made), null);
        const added = landed?.patch.points.map(({ id }) => id) ?? [];

        yield* look(bea);

        const sewn = yield* send(
          bea,
          {
            points: [],
            names: [],
            faces: [{ id: "+.0", was: null, now: added.slice(0, 3) }],
          },
          null
        );

        const undone = yield* send(
          ann,
          invert(landed?.patch ?? { points: [], faces: [], names: [] }),
          landed?.revision ?? 0
        );

        expect(outcomeOf(sewn.result)).toBe("landed");
        expect(outcomeOf(undone.result)).toBeInstanceOf(BuiltOn);
      })
    )
);

it.effect("an undo can't bring back a face whose corner is gone", () =>
  inOneFile((agents) =>
    Effect.gen(function* cornerGone() {
      const ann = item(agents, 0);
      const bea = item(agents, 1);
      const corner = item(ann.form.points, 0);

      const around = ann.form.cage.faces.flatMap((face, id) =>
        face.includes(0) ? [id] : []
      );

      const drop = (form: Form, faces: readonly number[], point: boolean) => ({
        points: point
          ? [{ id: corner, was: item(form.cage.positions, 0), now: null }]
          : [],
        names: [],
        faces: faces.map((face) => ({
          id: item(form.faces, face),
          was: item(form.cage.faces, face).map((v) => item(form.points, v)),
          now: null,
        })),
      });

      const first = yield* send(
        ann,
        drop(ann.form, around.slice(0, 1), false),
        null
      );

      yield* look(bea);

      const left = bea.form.cage.faces.flatMap((face, id) =>
        face.includes(0) ? [id] : []
      );

      const second = yield* send(bea, drop(bea.form, left, true), null);

      const undone = yield* send(
        ann,
        invert(first.landed?.patch ?? { points: [], faces: [], names: [] }),
        first.landed?.revision ?? 0
      );

      expect(outcomeOf(first.result)).toBe("landed");
      expect(outcomeOf(second.result)).toBe("landed");
      expect(outcomeOf(undone.result)).toBeInstanceOf(BuiltOn);
    })
  )
);
