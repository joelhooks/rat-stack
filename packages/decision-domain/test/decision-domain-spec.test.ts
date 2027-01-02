import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { ProofChecker, SpecChecker, spockLayer } from "@rat-stack/spec";
import { Config, Effect, FileSystem, Layer } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const module = "DecisionDomain";

const budget = "20 seconds";

const readSpec = FileSystem.FileSystem.use((fs) =>
  fs.readFileString(`${import.meta.dirname}/../spec/DecisionDomain.spock`)
);

const hasSolver = ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
  spawner.exitCode(ChildProcess.make("z3", ["-version"]))
).pipe(Effect.isSuccess);

const weakened = [
  ["NoteAnswers", "State::guard_was_seen"],
  ["SideChatEndsDeskWait", "State::desk_wait_holds"],
  ["ChatBypassesGuard", "State::valid_chat"],
  ["ChatWithoutReversible", "State::valid_chat"],
  ["ChatReusesMessage", "State::valid_chat"],
  ["PlainNoteWakes", "State::desk_wait_holds"],
  ["CountsProposals", "State::only_open_cards_count"],
  ["DeskOpens", "State::only_switchboard_opens"],
  ["SwitchboardTaps", "State::only_the_person_answers"],
  ["OthersUndo", "State::only_the_person_undoes"],
  ["SideChatAnswers", "State::only_the_person_answers"],
  ["WakesPersonSnooze", "State::person_snooze_holds"],
  ["TrustsAnySideChat", "State::only_its_own_side_chat_wakes_it"],
  ["SkipsGuard", "State::guard_was_seen"],
  ["DigestCoversFacts", "State::facts_leave_digest_alone"],
  ["StaleAnswerLands", "State::answers_fit_the_question"],
  ["WakeSurvivesUndo", "State::undone_answers_wake_nobody"],
  ["WakesEarly", "State::wakes_wait_for_the_window"],
  ["WakesTwice", "State::one_wake_per_answer"],
  ["WakesOnSnooze", "State::only_answers_wake"],
  ["MovesPinnedCard", "State::person_placement_holds"],
] as const;

it.layer(Layer.merge(NodeServices.layer, spockLayer), {
  excludeTestServices: true,
})("Decision domain protocol", (test) => {
  test.effect("safe exhausts its 3889 distinct states", () =>
    Effect.gen(function* exhaust() {
      const spec = yield* readSpec;

      const outcome = yield* SpecChecker.use((checker) =>
        checker.check({ budget, model: "safe", module, spec })
      );

      expect(outcome).toMatchObject({ distinct: 3889, kind: "checked" });
    })
  );

  test.effect("a chat tie survives undo and excludes the other chat", () =>
    Effect.gen(function* tie() {
      const spec = yield* readSpec;

      const outcome = yield* SpecChecker.use((checker) =>
        checker.check({ budget, model: "tie", module, spec })
      );

      expect(outcome).toMatchObject({ distinct: 5, kind: "checked" });
    })
  );

  for (const [model, violated] of weakened) {
    test.effect(`${model} breaks ${violated}`, () =>
      Effect.gen(function* weaken() {
        const spec = yield* readSpec;

        const outcome = yield* SpecChecker.use((checker) =>
          checker.check({ budget, model, module, spec })
        );

        expect(outcome).toMatchObject({ kind: "counterexample", violated });
      })
    );
  }

  test.effect("keeps all fifteen invariants without a bound", () =>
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

      expect(result).toMatchObject({
        backend: "spock-z3",
        kind: "proved",
        missing: 0,
        omitted: 0,
      });
    })
  );
});
