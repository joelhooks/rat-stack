import { expect, it } from "@effect/vitest";
import { SpecChecker } from "@rat-stack/spec";
import type { SpecRun } from "@rat-stack/spec";
import { Effect, FileSystem, Path } from "effect";

import { protocolLayer } from "./fixtures/protocol-spec.js";

const module = "JoinIntake";

const files = Effect.gen(function* readSpecFiles() {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dirname, "../../..");

  const read = (file: string) =>
    fileSystem.readFileString(path.join(root, file));

  return {
    read,
    installed: yield* fileSystem.exists(
      path.join(root, "packages/interest/package.json")
    ),
    spec: yield* read(`packages/core/spec/${module}.spock`),
  };
});

const check = (
  model: string,
  spec: string,
  budget: SpecRun["budget"] = "20 seconds"
) =>
  SpecChecker.use((checker) => checker.check({ budget, model, module, spec }));

const safety = [
  {
    model: "safe",
    distinct: 151_783,
    generated: 536_902,
    holds:
      "holds every safety invariant through crashes, provider retries and a Basin outage",
  },
  {
    model: "EraseSticky",
    distinct: 134_085,
    generated: 478_542,
    holds:
      "holds every safety invariant when setState reads then writes and the store refuses a save over an erase marker",
  },
] as const;

const weaker = [
  {
    model: "IndexAfterRecord",
    environment:
      "the Durable Object store writes the record before the sweep index",
    violates: "OwedIsFindable",
  },
  {
    model: "SetStateRace",
    environment:
      "the Durable Object store's setState reads and then writes in two calls",
    violates: "EraseWins",
  },
  {
    model: "EarlyErase",
    environment:
      "an erase lands between the request's commit read and commit write",
    violates: "EraseWins",
  },
  {
    model: "MarkBeforeSave",
    environment:
      "the store marks the sweep index before the record and the sweep clears it between",
    violates: "OwedIsFindable",
  },
] as const;

const flips = [
  {
    bug: "a late delivery result overwriting the erase marker",
    model: "EraseSticky",
    code: [
      {
        file: "packages/interest/src/join-contact-cell.ts",
        guard: "if (held?.erase === true && !erase)",
      },
      {
        file: "packages/interest/src/join-contact-store.ts",
        guard: "pending: contact.pending,",
      },
    ],
    guard: "ERASE_STICKY && self.contact.pend == Erase",
    invariant: "EraseWins",
    seeded: "false && self.contact.pend == Erase",
    twin: {
      file: "packages/interest/test/join-contact-cell.test.ts",
      title:
        "a delivery result read before an erase cannot overwrite the erase marker",
    },
  },
  {
    bug: "the answer leaving before the commit",
    model: "safe",
    code: [
      {
        file: "packages/core/src/join-intake.ts",
        guard:
          'yield* contacts.save(\n          withPending(withState(committed, "ready"), "delivery")\n        );\n\n        yield* request.afterResponse(',
      },
    ],
    guard: "self.req == Committing",
    invariant: "AnswerAtCommit",
    seeded: "self.req == RequestPhase::Recorded",
    twin: {
      file: "packages/core/test/join-answer-at-commit.model.test.ts",
      title:
        "join answers at commit before the provider is called, and waitUntil or the redelivery backstop settles the same submission id",
    },
  },
  {
    bug: "a deliverer sending its own key",
    model: "safe",
    code: [
      {
        file: "packages/core/src/join-delivery-machine.ts",
        guard: "submissionId: input.submissionId,",
      },
    ],
    guard: "self.keys | {Submission}",
    invariant: "SameKey",
    seeded: "self.keys | {Own(d)}",
    twin: {
      file: "packages/core/test/join-answer-at-commit.model.test.ts",
      title:
        "join answers at commit before the provider is called, and waitUntil or the redelivery backstop settles the same submission id",
    },
  },
  {
    bug: "delivery ignoring the erase marker",
    model: "safe",
    code: [
      {
        file: "packages/core/src/join-delivery-machine.ts",
        guard:
          "const erasure = yield* contacts.readErasure(input.submissionId);",
      },
    ],
    guard: "self.contact.rec in {Absent, Record::Held} || erase",
    invariant: "NoSendAfterErase",
    seeded: "self.contact.rec in {Absent, Record::Held}",
    twin: {
      file: "packages/core/test/intake-sweep.model.test.ts",
      title:
        "the sweep finishes pending work; sealed data goes first, erase markers survive until tombstones, and intake stops after erase or acceptance",
    },
  },
  {
    bug: "the erase marker removed before its event tombstone",
    model: "safe",
    code: [
      {
        file: "packages/core/src/intake-erase.ts",
        guard:
          '.completeErasure(submissionId)\n            .pipe(Effect.as("erased" as const))',
      },
    ],
    guard: "epc: ErasePhase::Tombstoning",
    invariant: "TombstoneBeforeRemove",
    seeded: "epc: ErasePhase::Removing",
    twin: {
      file: "packages/core/test/intake-sweep.model.test.ts",
      title:
        "the sweep finishes pending work; sealed data goes first, erase markers survive until tombstones, and intake stops after erase or acceptance",
    },
  },
  {
    bug: "a delivery result dropping the erase marker",
    model: "safe",
    code: [
      {
        file: "packages/core/src/join-contact-store.ts",
        guard: 'return pending === "erase" ||',
      },
    ],
    guard: "if p == Erase { Erase }",
    invariant: "EraseWins",
    seeded: "if p == Erase { Mark::None }",
    twin: {
      file: "packages/core/test/intake-sweep.model.test.ts",
      title:
        "the sweep finishes pending work; sealed data goes first, erase markers survive until tombstones, and intake stops after erase or acceptance",
    },
  },
  {
    bug: "the store indexing only pending deliveries",
    model: "safe",
    code: [
      {
        file: "packages/interest/src/join-contact-cell.ts",
        guard: "contact.erase || contact.deliveryPending === true",
      },
    ],
    guard: "indexed: p != None",
    invariant: "OwedIsFindable",
    seeded: "indexed: p == Delivery",
    twin: {
      file: "packages/interest/test/join-contact-erase.test.ts",
      title:
        "keeps the sweep's pending index in step with each contact's marker and clears it on erase",
    },
  },
] as const;

it.layer(protocolLayer, {
  excludeTestServices: true,
})("join intake model", (test) => {
  for (const { model, distinct, generated, holds } of safety) {
    test.effect(holds, () =>
      Effect.gen(function* safetyHolds() {
        const { spec } = yield* files;
        expect(yield* check(model, spec)).toEqual({
          kind: "checked",
          distinct,
          generated,
          depth: 31,
        });
      })
    );
  }

  test.effect(
    "settles every owed delivery or erase while the sweep keeps running",
    () =>
      Effect.gen(function* liveness() {
        const { spec } = yield* files;
        expect(yield* check("JoinIntakeSettles", spec)).toMatchObject({
          kind: "checked",
        });
      })
  );

  test.effect("delivery can remain owed without fair sweeps", () =>
    Effect.gen(function* noSweepFairness() {
      const { spec } = yield* files;

      const unfair = spec.replace(
        "weakly_fair(fn(s: State) { s.SweepVisit() }),",
        ""
      );

      const outcome = yield* check("JoinIntakeSettles", unfair);
      expect(outcome).toMatchObject({
        kind: "counterexample",
        kindDetail: "property",
        violated: "State::Settles",
      });
      expect(outcome.kind === "counterexample" && outcome.loopStart).toBeTypeOf(
        "number"
      );
    })
  );

  for (const { model, environment, violates } of weaker) {
    test.effect(`${violates} fails when ${environment}`, () =>
      Effect.gen(function* weakerEnvironment() {
        const { spec } = yield* files;
        const outcome = yield* check(model, spec);
        expect(outcome).toMatchObject({
          kindDetail: "invariant",
          kind: "counterexample",
          violated: `State::${violates}`,
        });
        expect(
          outcome.kind === "counterexample" && outcome.trace.length
        ).toBeGreaterThan(0);
      })
    );
  }

  for (const { bug, model, code, guard, invariant, seeded, twin } of flips) {
    test.effect(`${invariant} alone catches ${bug}`, () =>
      Effect.gen(function* guardFlip() {
        const { read, spec, installed } = yield* files;
        expect(spec.split(guard)).toHaveLength(2);

        if (installed || !twin.file.startsWith("packages/interest/")) {
          expect(yield* read(twin.file)).toContain(twin.title);

          for (const site of code) {
            expect(yield* read(site.file)).toContain(site.guard);
          }
        }

        const mutated = `${spec.replace(guard, seeded)}
model isolated {
    ..${model};
    invariants = [State::${invariant}];
}`;

        const outcome = yield* check("isolated", mutated);
        expect(outcome).toMatchObject({
          kindDetail: "invariant",
          kind: "counterexample",
          violated: `State::${invariant}`,
        });
        expect(
          outcome.kind === "counterexample" && outcome.trace.length
        ).toBeGreaterThan(0);
      })
    );
  }

  test.effect("never reports a spec that does not parse as checked", () =>
    Effect.gen(function* malformed() {
      const { spec } = yield* files;

      const outcome = yield* check(
        "safe",
        spec.replace("fn owed(", "fn owed((")
      );

      expect(outcome.kind === "notChecked" && outcome.reason).toContain(
        "expected a parameter"
      );
    })
  );

  test.effect("never reports a run stopped by its budget as checked", () =>
    Effect.gen(function* budgetKill() {
      const { spec } = yield* files;
      const outcome = yield* check("safe", spec, "1 millis");
      expect(outcome.kind === "notChecked" && outcome.reason).toContain(
        "budget"
      );
    })
  );
});
