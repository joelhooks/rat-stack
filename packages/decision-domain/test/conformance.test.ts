import { expect, it } from "@effect/vitest";
import published from "@rat-stack/decision-domain/vectors/decision-domain.v1.json" with { type: "json" };
import { Effect, Schema } from "effect";

import {
  DecisionDomainVectors,
  runDecisionDomainVectors,
} from "../src/conformance.ts";
import type { DecisionDomainStep } from "../src/conformance.ts";
import { DecisionActor } from "../src/decision-actor.context.ts";
import { OpenDecision } from "../src/open-decision.command.ts";
import { SubmitDecision } from "../src/submit-decision.command.ts";
import vectors from "../vectors/decision-domain.v1.json" with { type: "json" };
import { openRuntime, person, switchboard } from "./runtime.ts";

const decodeVectors = Schema.decodeUnknownEffect(DecisionDomainVectors, {
  onExcessProperty: "error",
});

const isSubmit = Schema.is(SubmitDecision);

type Step = typeof DecisionDomainStep.Type;

const failing = (
  results: readonly {
    readonly failures: readonly string[];
    readonly id: string;
  }[]
) => results.filter(({ failures }) => failures.length > 0);

const broken = Effect.fnUntraced(function* broken(
  distort: (step: Step) => Step
) {
  const suite = yield* decodeVectors(vectors);

  const results = yield* runDecisionDomainVectors(suite, (vector) =>
    openRuntime(vector, distort)
  );

  return failing(results).map(({ id }) => id);
});

it.effect("the hosted model passes every published vector", () =>
  Effect.gen(function* reference() {
    const suite = yield* decodeVectors(vectors);

    const results = yield* runDecisionDomainVectors(suite, (vector) =>
      openRuntime(vector)
    );

    expect(failing(results)).toEqual([]);
    expect(results).toHaveLength(143);
    expect(published).toEqual(vectors);
  })
);

const isSideChat = DecisionActor.guards.SideChatAgent;

const isOpen = Schema.is(OpenDecision);

const faults = [
  {
    host: "signs every caller in as the person",
    distort: (step: Step): Step => ({ ...step, actor: person }),
    breaks: 136,
    including: [
      "authority/desk/SubmitDecision",
      "authority/switchboard/SubmitDecision",
      "authority/switchboard/UndoDecision",
    ],
  },
  {
    host: "signs every caller in as Switchboard",
    distort: (step: Step): Step => ({ ...step, actor: switchboard }),
    breaks: 110,
    including: [
      "authority/desk/OpenDecision",
      "authority/desk/PostBulletin",
      "proposal/person-cannot-answer-one",
    ],
  },
  {
    host: "lets any side chat act on any card",
    distort: (step: Step): Step =>
      isSideChat(step.actor)
        ? {
            ...step,
            actor: {
              ...step.actor,
              decisionId: step.target,
              threadId: "side-1",
            },
          }
        : step,
    breaks: 3,
    including: [
      "side-chat/another-decisions-agent-is-refused",
      "side-chat/another-threads-agent-is-refused",
    ],
  },
  {
    host: "drops the proof that the guard was seen",
    distort: (step: Step): Step =>
      isSubmit(step.send)
        ? {
            ...step,
            send: new SubmitDecision({ ...step.send, guardSeen: undefined }),
          }
        : step,
    breaks: 4,
    including: ["guard/seen-text-is-accepted", "guard/wrong-proof-is-refused"],
  },
  {
    host: "makes a new submission key for each attempt",
    distort: (step: Step): Step =>
      isSubmit(step.send)
        ? {
            ...step,
            send: new SubmitDecision({
              ...step.send,
              submissionKey: `attempt-${step.at}`,
            }),
          }
        : step,
    breaks: 36,
    including: [
      "submission/identical-retry-changes-nothing",
      "undo/in-time-wakes-nobody",
    ],
  },
  {
    host: "opens every card with no undo window",
    distort: (step: Step): Step =>
      isOpen(step.send) && step.send.card !== undefined
        ? {
            ...step,
            send: new OpenDecision({
              ...step.send,
              card: { ...step.send.card, undoForMs: 0 },
            }),
          }
        : step,
    breaks: 11,
    including: [
      "undo/in-time-wakes-nobody",
      "wake/not-before-the-window-closes",
      "progress/work-waits-for-the-window",
    ],
  },
] as const;

for (const { breaks, distort, host, including } of faults) {
  it.effect(`a host that ${host} breaks ${breaks} vectors`, () =>
    Effect.gen(function* planted() {
      const ids = yield* broken(distort);

      expect(ids).toEqual(expect.arrayContaining([...including]));
      expect(ids).toHaveLength(breaks);
    })
  );
}
