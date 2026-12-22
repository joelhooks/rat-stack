import { Match, Schema } from "effect";

import type { DecisionSnapshot } from "./decision-machine.js";
import {
  ClosedReason,
  Decision,
  DecisionFailureView,
  DecisionIntent,
  DecisionNotice,
  DecisionProgress,
  Settlement,
  SubmitReceipt,
  Timestamp,
} from "./schema.js";
import {
  answerOf,
  canCheck,
  canRetry,
  canUndo,
  mayAnswer,
} from "./transitions.js";
import type { DecisionContext } from "./transitions.js";

export const DecisionAction = Schema.Literals([
  "answer",
  "check",
  "edit",
  "later",
  "reopen",
  "retry",
  "undo",
]);

type Action = typeof DecisionAction.Type;

const shared = {
  actions: Schema.Array(DecisionAction),
  decision: Decision,
  notice: Schema.NullOr(DecisionNotice),
};

const settledAnswer = {
  ...shared,
  answer: DecisionIntent.cases.Answer,
  at: Timestamp,
  progress: Schema.NullOr(DecisionProgress),
  settlement: Settlement,
};

const failedAttempt = { ...shared, failure: DecisionFailureView };

export const DecisionView = Schema.TaggedUnion({
  Accepted: settledAnswer,
  Checking: failedAttempt,
  Closed: {
    ...shared,
    answer: Schema.NullOr(DecisionIntent.cases.Answer),
    reason: ClosedReason,
  },
  Deferred: { ...shared, until: Schema.NullOr(Timestamp) },
  Edited: shared,
  Failed: failedAttempt,
  Idle: shared,
  Submitting: { ...shared, intent: DecisionIntent },
  Undoing: settledAnswer,
});

const isAccepted = Schema.is(SubmitReceipt.cases.Accepted);

const isDeferred = Schema.is(SubmitReceipt.cases.Deferred);

const unlabelled = DecisionIntent.cases.Answer.make({ values: {} });

const unexplained = {
  effect: "unknown",
  reason: "defect",
  retryable: false,
} as const;

const when = (offered: boolean, ...actions: readonly Action[]) =>
  offered ? actions : [];

const receiptOf = ({ intent, progress, receipt }: DecisionContext) => ({
  answer: answerOf(intent) ?? unlabelled,
  at: isAccepted(receipt) ? receipt.at : 0,
  progress: progress ?? null,
  settlement: isAccepted(receipt) ? receipt.settlement : ("admitted" as const),
});

export const viewOf = ({
  context,
  value,
}: Pick<DecisionSnapshot, "context" | "value">): typeof DecisionView.Type => {
  const base = { decision: context.decision, notice: context.notice ?? null };
  const failure = context.failure ?? unexplained;
  const retryable = canRetry(context);

  const open = [
    ...when(mayAnswer(context), "answer", "later"),
    "edit",
  ] as const;

  const { cases } = DecisionView;

  return Match.value(value).pipe(
    Match.when("accepted", () =>
      cases.Accepted.make({
        ...base,
        ...receiptOf(context),
        actions: when(canUndo(context), "undo"),
      })
    ),
    Match.when("checking", () =>
      cases.Checking.make({ ...base, actions: [], failure })
    ),
    Match.when("closed", () =>
      cases.Closed.make({
        ...base,
        actions: [],
        answer: isAccepted(context.receipt)
          ? (answerOf(context.intent) ?? null)
          : null,
        reason: context.closedReason ?? "resolved",
      })
    ),
    Match.when("deferred", () =>
      cases.Deferred.make({
        ...base,
        actions: [...open, "reopen"],
        until: isDeferred(context.receipt) ? context.receipt.until : null,
      })
    ),
    Match.when("edited", () =>
      cases.Edited.make({ ...base, actions: [...open, "reopen"] })
    ),
    Match.when("failed", () =>
      cases.Failed.make({
        ...base,
        actions: [
          ...when(retryable && mayAnswer(context), "answer", "later"),
          ...when(canCheck(context), "check"),
          "edit",
          ...when(retryable, "retry"),
        ],
        failure,
      })
    ),
    Match.when("submitting", () =>
      cases.Submitting.make({
        ...base,
        actions: [],
        intent: context.intent ?? unlabelled,
      })
    ),
    Match.when("undoing", () =>
      cases.Undoing.make({ ...base, ...receiptOf(context), actions: [] })
    ),
    Match.whenOr("hydrating", "idle", () =>
      cases.Idle.make({ ...base, actions: open })
    ),
    Match.exhaustive
  );
};
