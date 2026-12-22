import {
  Clock,
  Effect,
  Layer,
  Option,
  Record,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";

import {
  DecisionConflict,
  DecisionRefused,
  UndoTooLate,
} from "./failures/index.js";
import type { SubmitFailure, UndoFailure } from "./failures/index.js";
import { DecisionStore, DecisionTransport } from "./ports.js";
import {
  DecisionIntent,
  DecisionRecord,
  SubmitReceipt,
  UndoReceipt,
} from "./schema.js";
import type { Decision, Submission, UndoRequest } from "./schema.js";
import { isOffered } from "./submission.js";

type OwnerRecord = typeof DecisionRecord.Type;

type Receipt = typeof SubmitReceipt.Type;

interface OwnedDecision {
  readonly decision: typeof Decision.Type;
  readonly record: OwnerRecord;
  readonly submissions: Readonly<
    Record<
      string,
      { readonly receipt: Receipt; readonly submission: typeof Submission.Type }
    >
  >;
  readonly undos: Readonly<Record<string, typeof UndoReceipt.Type>>;
}

const sameIntent = Schema.toEquivalence(DecisionIntent);

const isAnswered = Schema.is(DecisionRecord.cases.Answered);

const isClosed = Schema.is(DecisionRecord.cases.Closed);

const settle = (
  owned: OwnedDecision,
  submission: typeof Submission.Type,
  at: number,
  undoForMs: number
): readonly [Receipt, OwnerRecord] => {
  const { revision } = submission;

  return DecisionIntent.match(submission.intent, {
    Answer: (intent): readonly [Receipt, OwnerRecord] => [
      SubmitReceipt.cases.Accepted.make({
        at,
        settlement: "recorded",
        undoForMs,
      }),
      DecisionRecord.cases.Answered.make({ at, intent, revision, undoForMs }),
    ],
    Defer: ({ until }): readonly [Receipt, OwnerRecord] => [
      SubmitReceipt.cases.Deferred.make({ revision, until }),
      DecisionRecord.cases.Deferred.make({ revision, until }),
    ],
    Edit: (): readonly [Receipt, OwnerRecord] => [
      SubmitReceipt.cases.Drafted.make({}),
      owned.record,
    ],
  });
};

export const makeMemoryDecisionHost = Effect.fnUntraced(
  function* makeMemoryDecisionHost(
    decision: typeof Decision.Type,
    options: { readonly undoForMs: number }
  ) {
    const owner = yield* SubscriptionRef.make<OwnedDecision>({
      decision,
      record: DecisionRecord.cases.Open.make({
        decision,
        revision: decision.revision,
      }),
      submissions: {},
      undos: {},
    });

    const accept = Effect.fnUntraced(function* accept(
      submission: typeof Submission.Type,
      owned: OwnedDecision
    ): Effect.fn.Return<
      readonly [Receipt, OwnedDecision],
      typeof SubmitFailure.Type
    > {
      const earlier = Record.get(owned.submissions, submission.key);

      if (Option.isSome(earlier)) {
        return sameIntent(earlier.value.submission.intent, submission.intent)
          ? [earlier.value.receipt, owned]
          : yield* new DecisionConflict({ record: owned.record });
      }

      if (submission.decisionId !== owned.decision.id) {
        return yield* new DecisionRefused({ reason: "closed" });
      }

      if (
        submission.revision !== owned.record.revision ||
        isAnswered(owned.record) ||
        isClosed(owned.record)
      ) {
        return yield* new DecisionConflict({ record: owned.record });
      }

      if (submission.contentDigest !== owned.decision.contentDigest) {
        return yield* new DecisionRefused({ reason: "content-changed" });
      }

      if (!isOffered(owned.decision, submission.intent)) {
        return yield* new DecisionRefused({ reason: "not-offered" });
      }

      const at = yield* Clock.currentTimeMillis;

      const [receipt, record] = settle(
        owned,
        submission,
        at,
        options.undoForMs
      );

      return [
        receipt,
        {
          ...owned,
          record,
          submissions: Record.set(owned.submissions, submission.key, {
            receipt,
            submission,
          }),
        },
      ];
    });

    const takeBack = Effect.fnUntraced(function* takeBack(
      request: typeof UndoRequest.Type,
      owned: OwnedDecision
    ): Effect.fn.Return<
      readonly [typeof UndoReceipt.Type, OwnedDecision],
      typeof UndoFailure.Type
    > {
      const earlier = Record.get(owned.undos, request.key);

      if (Option.isSome(earlier)) {
        return [earlier.value, owned];
      }

      const { record } = owned;

      if (request.revision !== record.revision || !isAnswered(record)) {
        return yield* new DecisionConflict({ record });
      }

      const now = yield* Clock.currentTimeMillis;

      if (now >= record.at + record.undoForMs) {
        return yield* new UndoTooLate({ revision: record.revision });
      }

      const revision = record.revision + 1;
      const reopened = { ...owned.decision, revision };
      const receipt = UndoReceipt.make({ revision });

      return [
        receipt,
        {
          ...owned,
          decision: reopened,
          record: DecisionRecord.cases.Open.make({
            decision: reopened,
            revision,
          }),
          undos: Record.set(owned.undos, request.key, receipt),
        },
      ];
    });

    const layer = Layer.mergeAll(
      Layer.succeed(
        DecisionTransport,
        DecisionTransport.of({
          submit: Effect.fn("MemoryDecision.submit")((submission) =>
            SubscriptionRef.modifyEffect(owner, (owned) =>
              accept(submission, owned)
            )
          ),
          undo: Effect.fn("MemoryDecision.undo")((request) =>
            SubscriptionRef.modifyEffect(owner, (owned) =>
              takeBack(request, owned)
            )
          ),
        })
      ),
      Layer.succeed(
        DecisionStore,
        DecisionStore.of({
          changes: (decisionId) =>
            decisionId === decision.id
              ? SubscriptionRef.changes(owner).pipe(
                  Stream.map(({ record }) => record)
                )
              : Stream.empty,
          read: Effect.fn("MemoryDecision.read")(function* read(decisionId) {
            const { record } = yield* SubscriptionRef.get(owner);

            return decisionId === decision.id
              ? Option.some(record)
              : Option.none();
          }),
        })
      )
    );

    return {
      layer,
      publish: Effect.fn("MemoryDecision.publish")((record: OwnerRecord) =>
        SubscriptionRef.update(owner, (owned) => ({ ...owned, record }))
      ),
      record: SubscriptionRef.get(owner).pipe(
        Effect.map(({ record }) => record)
      ),
    };
  }
);
