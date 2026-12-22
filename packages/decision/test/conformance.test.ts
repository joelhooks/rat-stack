import { expect, it } from "@effect/vitest";
import published from "@rat-stack/decision/vectors/decision.v1.json" with { type: "json" };
import { Effect, Match, Option, Predicate, Schema } from "effect";

import {
  DecisionStep,
  DecisionVectors,
  observeView,
  runDecisionVectors,
} from "../src/conformance.js";
import type {
  DecisionVector,
  DecisionVectorAdapter,
} from "../src/conformance.js";
import {
  DecisionDeliveryFailed,
  DecisionStoreUnavailable,
  SubmitFailure,
  UndoFailure,
} from "../src/index.js";
import vectors from "../vectors/decision.v1.json" with { type: "json" };
import { openScriptedHost } from "./scripted-host.js";

const decodeVectors = Schema.decodeUnknownEffect(DecisionVectors, {
  onExcessProperty: "error",
});

const isSubmitFailure = Schema.is(SubmitFailure);

const isUndoFailure = Schema.is(UndoFailure);

const isUnavailable = Schema.is(DecisionStoreUnavailable);

const isDefect = Predicate.isTagged("Defect");

const lost = Effect.die(new Error("synthetic defect"));

type Step = typeof DecisionStep.Type;

const adapterFor = (distort: (step: Step) => Step) =>
  Effect.fnUntraced(function* open(vector: typeof DecisionVector.Type) {
    const { decision, policy, record } = vector;

    const host = yield* openScriptedHost(
      record === undefined ? { decision, policy } : { decision, policy, record }
    );

    const adapter: DecisionVectorAdapter = {
      observe: Effect.sync(() => observeView(host.view(), host.sentKeys)),
      step: (step) =>
        DecisionStep.match(distort(step), {
          Advance: ({ ms }) => host.advance(ms),
          ReplyRead: ({ reply }) =>
            host.reads.settle(
              isUnavailable(reply)
                ? Effect.fail(reply)
                : Effect.succeed(Option.fromNullOr(reply.record))
            ),
          ReplySubmit: ({ reply }) =>
            host.submits.settle(
              Match.value(reply).pipe(
                Match.when(isSubmitFailure, (failure) => Effect.fail(failure)),
                Match.when(isDefect, () => lost),
                Match.orElse((receipt) => Effect.succeed(receipt))
              )
            ),
          ReplyUndo: ({ reply }) =>
            host.undos.settle(
              Match.value(reply).pipe(
                Match.when(isUndoFailure, (failure) => Effect.fail(failure)),
                Match.when(isDefect, () => lost),
                Match.orElse((receipt) => Effect.succeed(receipt))
              )
            ),
          Send: ({ event }) => host.send(event),
        }),
    };

    return adapter;
  });

const failing = (
  results: readonly {
    readonly failures: readonly string[];
    readonly id: string;
  }[]
) => results.filter(({ failures }) => failures.length > 0);

it.effect("the decision machine passes every published vector", () =>
  Effect.gen(function* reference() {
    const suite = yield* decodeVectors(vectors);

    const results = yield* runDecisionVectors(
      suite,
      adapterFor((step) => step)
    );

    expect(failing(results)).toEqual([]);
    expect(results.map(({ id }) => id)).toEqual(
      suite.cases.map(({ id }) => id)
    );
    expect(published).toEqual(vectors);
  })
);

it.effect("a recurring card gets a new key for each question", () =>
  Effect.gen(function* recurring() {
    const { cases } = yield* decodeVectors(vectors);

    const recurringCases = cases.filter(
      ({ cardId }) => cardId === "weekly-digest"
    );

    const keys = recurringCases.flatMap(({ expect: { sentKeys } }) => sentKeys);

    expect(recurringCases.length).toBeGreaterThan(1);
    expect(new Set(keys).size).toBe(keys.length);
  })
);

it.effect(
  "names the vectors broken by an adapter that reports unknown sends as not sent",
  () =>
    Effect.gen(function* faulty() {
      const suite = yield* decodeVectors(vectors);

      const results = yield* runDecisionVectors(
        suite,
        adapterFor((step) =>
          DecisionStep.guards.ReplySubmit(step) &&
          Predicate.isTagged(step.reply, "DecisionDeliveryFailed")
            ? DecisionStep.cases.ReplySubmit.make({
                reply: new DecisionDeliveryFailed({
                  effect: "not-applied",
                  reason: step.reply.reason,
                  retryable: step.reply.retryable,
                }),
              })
            : step
        )
      );

      expect(failing(results).map(({ id }) => id)).toEqual([
        "unknown-send-offers-a-check-and-no-retry",
        "unknown-send-ignores-a-forced-retry",
        "unknown-then-edit-cannot-answer-again",
        "check-with-no-record-stays-unknown",
        "check-that-fails-stays-unknown",
        "check-finds-the-recorded-answer",
        "later-refusal-keeps-an-earlier-unknown",
      ]);
    })
);
