import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { ProofChecker, SpecChecker, spockLayer } from "@rat-stack/spec";
import type { TraceStep } from "@rat-stack/spec";
import {
  Config,
  Context,
  Effect,
  FileSystem,
  Layer,
  Match,
  Path,
  Result,
} from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { Ledger, ledgerLayer } from "../src/ledger.js";
import type { LandedMove } from "../src/ledger.js";
import { diff, emptyForm, invert } from "../src/patch.js";
import type { Form } from "../src/patch.js";
import {
  AgreeSeam,
  CurrentSpeaker,
  ModelName,
  RULES,
  SharedModel,
  SharedModels,
} from "../src/shared-model.js";
import { EventFile, sqlitePlatform } from "../src/sqlite-host.js";
import { item } from "../src/vector.js";

const module = "CommitRule";

const budget = "20 seconds";

const readSpec = FileSystem.FileSystem.use((files) =>
  files.readFileString(`${import.meta.dirname}/../spec/${module}.spock`)
);

const check = Effect.fnUntraced(function* check(model: string) {
  const spec = yield* readSpec;

  return yield* SpecChecker.use((checker) =>
    checker.check({ budget, model, module, spec })
  );
});

const hasSolver = ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
  spawner.exitCode(ChildProcess.make("z3", ["-version"]))
).pipe(Effect.isSuccess);

const triangle: Form = {
  ...emptyForm(false, 0),
  cage: {
    positions: [
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
    ],
    faces: [[0, 1, 2]],
  },
  points: ["+.0", "+.1", "+.2"],
  faces: ["+.0"],
  homes: [null],
};

const everything = { points: [], faces: [], names: [] };

interface Person {
  readonly agent: string;
  readonly ledger: Ledger["Service"];
  readonly mine: LandedMove[];
  saw: number;
  position: number;
  height: number;
}

const openFile = Effect.gen(function* openFile() {
  const files = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = yield* files.makeTempDirectoryScoped();
  const file = path.join(folder, "model.sqlite");

  // oxlint-disable-next-line unicorn/no-array-method-this-argument -- Effect.forEach is the Effect combinator, not Array#forEach with a thisArg.
  const people = yield* Effect.forEach(["ann", "bea"], (agent) =>
    Layer.build(ledgerLayer({ file, model: "m", agent })).pipe(
      Effect.map((context): Person => ({
        agent,
        ledger: Context.get(context, Ledger),
        mine: [],
        saw: 0,
        position: 0,
        height: 0,
      }))
    )
  );

  const models = yield* Layer.build(
    SharedModels.layer(Layer.empty).pipe(
      Layer.provide(sqlitePlatform),
      Layer.provide(EventFile.layer({ file, rules: RULES, writer: "all" })),
      Layer.provide(SecureRandom.layerWebCrypto)
    )
  );

  const { ledger } = item(people, 0);

  yield* ledger.commit({
    base: 0,
    did: "a triangle",
    patch: diff(emptyForm(false, 0), triangle),
    reads: everything,
    undoes: null,
    place: null,
  });
  yield* ledger.declareSeam("seam", ["1.2"], ["ann", "bea"]);

  return { people, shared: Context.get(models, SharedModel) };
});

const look = Effect.fnUntraced(function* look(person: Person) {
  const news = yield* person.ledger.since(person.position);

  person.position = news.position;

  for (const move of news.moves) {
    const height = move.patch.points.find(({ id }) => id === "1.0")?.now?.[2];

    person.saw = move.revision;
    person.height = height ?? person.height;

    if (move.by === person.agent && move.undoes === null) {
      person.mine.push(move);
    }
  }
});

const lift = Effect.fnUntraced(function* lift(
  person: Person,
  id: string,
  from: readonly [number, number, number]
) {
  const [x, y, z] = from;

  yield* person.ledger.commit({
    base: person.saw,
    did: "lift it",
    patch: {
      points: [{ id, was: from, now: [x, y, z + 1] }],
      faces: [],
      names: [],
    },
    reads: everything,
    undoes: null,
    place: null,
  });
  yield* look(person);
});

const undoFirst = Effect.fnUntraced(function* undoFirst(
  people: readonly Person[],
  person: Person
) {
  const last = item(
    people.flatMap(({ mine }) => mine.filter(({ did }) => did === "lift it")),
    0
  );

  yield* person.ledger.commit({
    base: person.saw,
    did: "take it back",
    patch: invert(last.patch),
    reads: everything,
    undoes: last.revision,
    place: null,
  });
  yield* look(person);
});

const act = (
  { people, shared }: Effect.Success<typeof openFile>,
  { action, state }: TraceStep
) => {
  const person = item(people, Math.max(1, Number(state.actor)) - 1);

  return Match.value(action).pipe(
    Match.when("State::look", () => look(person)),
    Match.when("State::commit", () =>
      lift(person, "1.0", [0, 0, person.height])
    ),
    Match.when("State::move_seam", () => lift(person, "1.2", [0, 1, 0])),
    Match.when("State::claim", () => person.ledger.claim("point", ["1.0"], 20)),
    Match.when("State::undo", () => undoFirst(people, person)),
    Match.when("State::agree", () =>
      shared
        .send(
          SharedModel.ref(ModelName.make("m")),
          new AgreeSeam({ seam: "seam", minutes: 20 })
        )
        .pipe(
          Effect.provideService(CurrentSpeaker, {
            name: person.agent,
            directs: false,
          }),
          Effect.asVoid
        )
    ),
    Match.orElse(() => Effect.die(`Unexpected action ${action ?? "none"}`))
  );
};

it.layer(Layer.merge(NodeServices.layer, spockLayer), {
  excludeTestServices: true,
})("the commit rule", (test) => {
  test.effect("holds in every state two agents can reach", () =>
    Effect.gen(function* safe() {
      expect(yield* check("safe")).toMatchObject({
        kind: "checked",
        distinct: 41_652,
      });
    })
  );

  test.effect("holds by induction, for any number of moves", () =>
    Effect.gen(function* induction() {
      const spec = yield* readSpec;
      const ci = yield* Config.String("CI").pipe(Config.withDefault("false"));

      const result = yield* ProofChecker.use((checker) =>
        checker.prove({ budget, model: "unbounded_proof", module, spec })
      );

      if (ci !== "true" && !(yield* hasSolver)) {
        expect(result.kind === "notChecked" && result.reason).toContain("z3");

        return;
      }

      expect(result).toMatchObject({ kind: "proved", missing: 0, omitted: 0 });
    })
  );

  test.effect(
    "a move that brought an ended claim back would give a point two holders",
    () =>
      Effect.gen(function* revived() {
        expect(yield* check("RevivesClaim")).toMatchObject({
          kind: "counterexample",
          violated: "State::one_holder",
        });
      })
  );

  for (const [model, violated, refusal] of [
    ["SkipStale", "nothing_overwritten", "StaleRevision"],
    ["IgnoreClaim", "claims_hold", "RegionClaimed"],
    ["UndoOthers", "undo_is_your_own", "Unknown"],
    ["UndoHidesChange", "nothing_overwritten", "StaleRevision"],
    ["OneSideAgrees", "seams_need_both", "SeamNeedsBoth"],
  ] as const) {
    test.effect(
      `${model} breaks ${violated}, and the real file refuses that last step`,
      () =>
        Effect.gen(function* replay() {
          const outcome = yield* check(model);

          if (outcome.kind !== "counterexample") {
            return expect.unreachable(`${model} should break`);
          }

          expect(outcome.violated).toBe(`State::${violated}`);

          const world = yield* openFile;
          const steps = outcome.trace.slice(1);

          for (const person of world.people) {
            yield* look(person);
          }

          for (const step of steps.slice(0, -1)) {
            yield* act(world, step);
          }

          const last = yield* Effect.result(
            act(world, item(steps, steps.length - 1))
          );

          expect(Result.isFailure(last) ? last.failure._tag : "landed").toBe(
            refusal
          );

          return yield* Effect.void;
        }).pipe(Effect.scoped)
    );
  }
});
