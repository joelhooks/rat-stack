import { Effect, Schema } from "effect";

import { DecisionEvent } from "./decision-machine.js";
import {
  DecisionStoreUnavailable,
  SubmitFailure,
  UndoFailure,
} from "./failures/index.js";
import {
  Decision,
  DecisionNotice,
  DecisionPolicy,
  DecisionProgress,
  DecisionRecord,
  RemoteEffect,
  Revision,
  Settlement,
  SubmissionKey,
  SubmitReceipt,
  UndoReceipt,
} from "./schema.js";
import { DecisionAction, DecisionView } from "./view.js";

const Defect = Schema.TaggedStruct("Defect", {});

export const DecisionStep = Schema.TaggedUnion({
  Send: { event: DecisionEvent },
  ReplySubmit: { reply: Schema.Union([SubmitReceipt, SubmitFailure, Defect]) },
  ReplyUndo: { reply: Schema.Union([UndoReceipt, UndoFailure, Defect]) },
  ReplyRead: {
    reply: Schema.Union([
      Schema.Struct({ record: Schema.NullOr(DecisionRecord) }),
      DecisionStoreUnavailable,
    ]),
  },
  Advance: { ms: Schema.Int.check(Schema.isGreaterThan(0)) },
});

export const DecisionObservation = Schema.Struct({
  phase: Schema.Literals([
    "Accepted",
    "Checking",
    "Closed",
    "Deferred",
    "Edited",
    "Failed",
    "Idle",
    "Submitting",
    "Undoing",
  ]),
  revision: Revision,
  actions: Schema.Array(DecisionAction),
  notice: Schema.NullOr(DecisionNotice),
  effect: Schema.NullOr(RemoteEffect).annotate({
    description: "What a failed card may claim about the last send",
  }),
  receipt: Schema.NullOr(
    Schema.Struct({
      settlement: Settlement,
      stage: Schema.NullOr(DecisionProgress.fields.stage),
      values: Schema.Record(Schema.String, Schema.String),
    })
  ),
  sentKeys: Schema.Array(SubmissionKey),
});

export const DecisionVector = Schema.Struct({
  id: Schema.NonEmptyString,
  cardId: Schema.optionalKey(Schema.NonEmptyString).annotate({
    description: "Telemetry id a recurring card reuses; it never forms a key",
  }),
  decision: Decision,
  policy: DecisionPolicy,
  record: Schema.optionalKey(DecisionRecord),
  steps: Schema.Array(DecisionStep),
  expect: DecisionObservation,
});

export const DecisionVectors = Schema.Struct({
  version: Schema.Literal(1),
  cases: Schema.NonEmptyArray(DecisionVector),
});

export interface DecisionVectorAdapter {
  readonly step: (step: typeof DecisionStep.Type) => Effect.Effect<void>;
  readonly observe: Effect.Effect<typeof DecisionObservation.Type>;
}

type Receipt = (typeof DecisionObservation.Type)["receipt"];

const noReceipt = (): Receipt => null;

const receiptOf = DecisionView.match({
  Accepted: ({ answer, progress, settlement }): Receipt => ({
    settlement,
    stage: progress?.stage ?? null,
    values: answer.values,
  }),
  Checking: noReceipt,
  Closed: noReceipt,
  Deferred: noReceipt,
  Edited: noReceipt,
  Failed: noReceipt,
  Idle: noReceipt,
  Submitting: noReceipt,
  Undoing: ({ answer, progress, settlement }): Receipt => ({
    settlement,
    stage: progress?.stage ?? null,
    values: answer.values,
  }),
});

type RemoteClaim = (typeof DecisionObservation.Type)["effect"];

const noClaim = (): RemoteClaim => null;

const effectOf = DecisionView.match({
  Accepted: noClaim,
  Checking: ({ failure }): RemoteClaim => failure.effect,
  Closed: noClaim,
  Deferred: noClaim,
  Edited: noClaim,
  Failed: ({ failure }): RemoteClaim => failure.effect,
  Idle: noClaim,
  Submitting: noClaim,
  Undoing: noClaim,
});

export const observeView = (
  view: typeof DecisionView.Type,
  sentKeys: readonly string[]
): typeof DecisionObservation.Type => ({
  actions: view.actions.toSorted(),
  effect: effectOf(view),
  notice: view.notice,
  phase: view._tag,
  receipt: receiptOf(view),
  revision: view.decision.revision,
  sentKeys,
});

const sameField = {
  actions: Schema.toEquivalence(DecisionObservation.fields.actions),
  effect: Schema.toEquivalence(DecisionObservation.fields.effect),
  notice: Schema.toEquivalence(DecisionObservation.fields.notice),
  phase: Schema.toEquivalence(DecisionObservation.fields.phase),
  receipt: Schema.toEquivalence(DecisionObservation.fields.receipt),
  revision: Schema.toEquivalence(DecisionObservation.fields.revision),
  sentKeys: Schema.toEquivalence(DecisionObservation.fields.sentKeys),
};

const mismatches = (
  actual: typeof DecisionObservation.Type,
  expected: typeof DecisionObservation.Type
) =>
  Object.entries({
    actions: sameField.actions(actual.actions, expected.actions),
    effect: sameField.effect(actual.effect, expected.effect),
    notice: sameField.notice(actual.notice, expected.notice),
    phase: sameField.phase(actual.phase, expected.phase),
    receipt: sameField.receipt(actual.receipt, expected.receipt),
    revision: sameField.revision(actual.revision, expected.revision),
    sentKeys: sameField.sentKeys(actual.sentKeys, expected.sentKeys),
  }).flatMap(([field, matches]) => (matches ? [] : [field]));

export const runDecisionVectors = Effect.fn("Decision.conformance.run")(
  function* runDecisionVectors<E, R>(
    vectors: typeof DecisionVectors.Type,
    open: (
      vector: typeof DecisionVector.Type
    ) => Effect.Effect<DecisionVectorAdapter, E, R>
  ) {
    const ids = new Set<string>();

    return yield* Effect.forEach(
      vectors.cases,
      Effect.fnUntraced(function* runVector(
        vector: typeof DecisionVector.Type
      ) {
        const repeated = ids.has(vector.id) ? ["duplicate id"] : [];
        ids.add(vector.id);
        const adapter = yield* open(vector);

        yield* Effect.forEach(vector.steps, adapter.step, {
          concurrency: 1,
          discard: true,
        });

        const actual = yield* adapter.observe;

        return {
          failures: [...repeated, ...mismatches(actual, vector.expect)],
          id: vector.id,
        };
      }),
      { concurrency: 1 }
    );
  }
);
