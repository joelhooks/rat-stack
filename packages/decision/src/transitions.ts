import { Cause, Match, Option, Record, Schema } from "effect";

import type { SubmitFailure, UndoFailure } from "./failures/index.js";
import { DecisionIntent, DecisionRecord, SubmitReceipt } from "./schema.js";
import type {
  ClosedReason,
  Decision,
  DecisionAnswer,
  DecisionFailureView,
  DecisionNotice,
  DecisionPolicy,
  DecisionProgress,
  UndoReceipt,
} from "./schema.js";
import { isOffered } from "./submission.js";

type Intent = typeof DecisionIntent.Type;

type Failure = typeof DecisionFailureView.Type;

type Notice = typeof DecisionNotice.Type;

type OwnerRecord = typeof DecisionRecord.Type;

type Progress = typeof DecisionProgress.Type;

interface UnsettledAnswer {
  readonly failure: Failure;
  readonly intent: DecisionAnswer;
}

export interface DecisionContext {
  readonly closedReason: typeof ClosedReason.Type | undefined;
  readonly decision: typeof Decision.Type;
  readonly failure: Failure | undefined;
  readonly intent: Intent | undefined;
  readonly notice: Notice | undefined;
  readonly policy: typeof DecisionPolicy.Type;
  readonly progress: Progress | undefined;
  readonly receipt: typeof SubmitReceipt.Type | undefined;
  readonly record: OwnerRecord | undefined;
  readonly undoForMs: number;
  readonly unsettled: UnsettledAnswer | undefined;
}

type DecisionTarget =
  | "accepted"
  | "closed"
  | "deferred"
  | "edited"
  | "failed"
  | "idle"
  | "submitting";

export interface DecisionMove {
  readonly context: Partial<DecisionContext>;
  readonly reenter?: boolean;
  readonly target: DecisionTarget;
}

const cleared = {
  closedReason: undefined,
  failure: undefined,
  notice: undefined,
  undoForMs: 0,
  unsettled: undefined,
} as const;

const unanswered = {
  ...cleared,
  intent: undefined,
  progress: undefined,
  receipt: undefined,
} as const;

const isAnswer = Schema.is(DecisionIntent.cases.Answer);

const isDefer = Schema.is(DecisionIntent.cases.Defer);

const isEdit = Schema.is(DecisionIntent.cases.Edit);

const isAccepted = Schema.is(SubmitReceipt.cases.Accepted);

export const answerOf = (intent: Intent | undefined) =>
  isAnswer(intent) ? intent : undefined;

const sameChoices = Record.makeEquivalence<string, string>(
  (left, right) => left === right
);

const isSameAnswer = (intent: Intent, recorded: DecisionAnswer) =>
  isAnswer(intent) &&
  sameChoices(intent.values, recorded.values) &&
  sameChoices(intent.rows ?? {}, recorded.rows ?? {});

const atRevision = (decision: typeof Decision.Type, revision: number) => ({
  ...decision,
  revision,
});

const answerMayStand = ({ failure, intent, unsettled }: DecisionContext) =>
  unsettled !== undefined ||
  (isAnswer(intent) && failure?.effect !== "not-applied");

const latestProgress = (
  shown: Progress | undefined,
  reported: Progress | undefined
) =>
  shown === undefined ||
  (reported !== undefined && reported.sequence > shown.sequence)
    ? reported
    : shown;

const workStarted = (progress: Progress | undefined) =>
  progress !== undefined && progress.stage !== "queued";

const foldAnswered = (
  context: DecisionContext,
  {
    at,
    intent,
    progress: reported,
    revision,
    undoForMs,
  }: typeof DecisionRecord.cases.Answered.Type
): DecisionMove => {
  const newer = revision > context.decision.revision;
  const alreadyAccepted = !newer && isAccepted(context.receipt);

  const answeredElsewhere =
    !newer &&
    context.intent !== undefined &&
    !isSameAnswer(context.intent, intent);

  const progress = latestProgress(
    newer ? undefined : context.progress,
    reported
  );

  const undoClosed = answeredElsewhere || workStarted(progress);
  const remaining = alreadyAccepted ? context.undoForMs : undoForMs;
  const previousNotice = alreadyAccepted ? context.notice : undefined;

  return {
    context: {
      ...cleared,
      decision: atRevision(context.decision, revision),
      intent,
      notice: answeredElsewhere ? "answered-elsewhere" : previousNotice,
      receipt: SubmitReceipt.cases.Accepted.make({
        at,
        settlement: "recorded",
        undoForMs,
      }),
      progress,
      undoForMs: undoClosed ? 0 : remaining,
    },
    reenter: newer,
    target: "accepted",
  };
};

export const foldRecord = (
  context: DecisionContext,
  record: OwnerRecord
): DecisionMove | undefined => {
  const current = context.decision.revision;

  if (record.revision < current) {
    return undefined;
  }

  return DecisionRecord.match(record, {
    Answered: (answered) => foldAnswered(context, answered),
    Closed: ({ reason, revision }): DecisionMove | undefined =>
      revision === current &&
      reason === "resolved" &&
      context.progress?.stage === "completed"
        ? undefined
        : {
            context: {
              ...(revision > current ? unanswered : cleared),
              closedReason: reason,
              decision: atRevision(context.decision, revision),
            },
            target: "closed",
          },
    Deferred: ({ revision, until }): DecisionMove | undefined =>
      revision === current && answerMayStand(context)
        ? undefined
        : {
            context: {
              ...cleared,
              decision: atRevision(context.decision, revision),
              intent: DecisionIntent.cases.Defer.make({ until }),
              progress: undefined,
              receipt: SubmitReceipt.cases.Deferred.make({ revision, until }),
            },
            target: "deferred",
          },
    Open: ({ decision, revision }): DecisionMove | undefined =>
      revision > current && decision.id === context.decision.id
        ? {
            context: {
              ...unanswered,
              decision: atRevision(decision, revision),
            },
            target: "idle",
          }
        : undefined,
  });
};

export const foldNewer = (context: DecisionContext, record: OwnerRecord) =>
  record.revision > context.decision.revision
    ? foldRecord(context, record)
    : undefined;

const keepProgress = (
  context: DecisionContext,
  { progress: reported }: typeof DecisionRecord.cases.Answered.Type
) => {
  const progress = latestProgress(context.progress, reported);

  return {
    context: {
      progress,
      undoForMs: workStarted(progress) ? 0 : context.undoForMs,
    },
  };
};

export const foldWhileUndoing = (
  context: DecisionContext,
  record: OwnerRecord
) =>
  record.revision === context.decision.revision &&
  DecisionRecord.guards.Answered(record)
    ? keepProgress(context, record)
    : foldNewer(context, record);

export const hydrate = (context: DecisionContext): DecisionMove =>
  (context.record === undefined
    ? undefined
    : foldRecord(context, context.record)) ?? { context: {}, target: "idle" };

export const mayAnswer = ({ policy, unsettled }: DecisionContext) =>
  unsettled === undefined || policy.replaySafe;

export const canRetry = ({ failure, policy }: DecisionContext) =>
  failure?.retryable === true &&
  (failure.effect === "not-applied" || policy.replaySafe);

export const canCheck = ({ failure, unsettled }: DecisionContext) =>
  failure?.effect === "unknown" || unsettled !== undefined;

export const canUndo = ({ undoForMs }: DecisionContext) => undoForMs > 0;

export const begin = (
  context: DecisionContext,
  intent: Intent
): DecisionMove | undefined =>
  isOffered(context.decision, intent) && (isEdit(intent) || mayAnswer(context))
    ? {
        context: {
          failure: undefined,
          intent,
          notice: undefined,
          receipt: undefined,
        },
        target: "submitting",
      }
    : undefined;

export const beginAfterFailure = (context: DecisionContext, intent: Intent) =>
  isEdit(intent) || canRetry(context) ? begin(context, intent) : undefined;

export const retry = (context: DecisionContext): DecisionMove | undefined =>
  canRetry(context) && context.intent !== undefined
    ? begin(context, context.intent)
    : undefined;

const fail = (context: DecisionContext, reported: Failure): DecisionMove => {
  const answer = answerOf(context.intent);

  const failure: Failure =
    answer !== undefined && context.unsettled !== undefined
      ? { ...reported, effect: "unknown" }
      : reported;

  return {
    context: {
      failure,
      notice: undefined,
      unsettled:
        answer !== undefined && failure.effect === "unknown"
          ? { failure, intent: answer }
          : context.unsettled,
    },
    target: "failed",
  };
};

export const settleTimeout = (context: DecisionContext) =>
  fail(context, { effect: "unknown", reason: "timeout", retryable: true });

const unexpectedReceipt = (context: DecisionContext) =>
  fail(context, {
    effect: "unknown",
    reason: "unexpected-receipt",
    retryable: false,
  });

export const settleReceipt = (
  context: DecisionContext,
  receipt: typeof SubmitReceipt.Type
): DecisionMove =>
  SubmitReceipt.match(receipt, {
    Accepted: (accepted): DecisionMove =>
      isAnswer(context.intent)
        ? {
            context: {
              ...cleared,
              receipt: accepted,
              undoForMs: accepted.undoForMs,
            },
            target: "accepted",
          }
        : unexpectedReceipt(context),
    Deferred: (deferred): DecisionMove =>
      isDefer(context.intent) && deferred.revision >= context.decision.revision
        ? {
            context: {
              ...cleared,
              decision: atRevision(context.decision, deferred.revision),
              receipt: deferred,
            },
            target: "deferred",
          }
        : unexpectedReceipt(context),
    Drafted: (drafted): DecisionMove =>
      isEdit(context.intent)
        ? { context: { receipt: drafted }, target: "edited" }
        : unexpectedReceipt(context),
  });

export const settleFailure = (
  context: DecisionContext,
  cause: Cause.Cause<typeof SubmitFailure.Type>
): DecisionMove =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () =>
      fail(context, { effect: "unknown", reason: "defect", retryable: true }),
    onSome: Match.typeTags<typeof SubmitFailure.Type>()({
      DecisionConflict: ({ record }) =>
        foldRecord(context, record) ??
        fail(context, {
          effect: "unknown",
          reason: "conflict",
          retryable: false,
        }),
      DecisionDeliveryFailed: ({ effect, reason, retryable }) =>
        fail(context, { effect, reason, retryable }),
      DecisionRefused: ({ reason }) =>
        fail(context, { effect: "not-applied", reason, retryable: false }),
    }),
  });

const backToFailed = (
  { failure, intent, unsettled }: DecisionContext,
  notice?: Notice
): DecisionMove => ({
  context: {
    failure: unsettled?.failure ?? failure,
    intent: unsettled?.intent ?? intent,
    notice,
  },
  target: "failed",
});

export const checkFailed = (context: DecisionContext) =>
  backToFailed(context, "check-failed");

export const settleCheck = (
  context: DecisionContext,
  record: Option.Option<OwnerRecord>
): DecisionMove =>
  record.pipe(
    Option.flatMapNullishOr((found) => foldRecord(context, found)),
    Option.getOrElse(() => backToFailed(context, "still-unknown"))
  );

export const reopen = (context: DecisionContext): DecisionMove =>
  context.unsettled === undefined
    ? { context: unanswered, target: "idle" }
    : backToFailed(context);

const stillAccepted = (notice: Notice, undoForMs: number): DecisionMove => ({
  context: { notice, undoForMs },
  target: "accepted",
});

export const undoUnknown = ({ policy, undoForMs }: DecisionContext) =>
  stillAccepted("undo-unknown", policy.replaySafe ? undoForMs : 0);

export const settleUndo = (
  context: DecisionContext,
  { revision }: typeof UndoReceipt.Type
): DecisionMove =>
  revision > context.decision.revision
    ? {
        context: {
          ...unanswered,
          decision: atRevision(context.decision, revision),
        },
        target: "idle",
      }
    : undoUnknown(context);

export const settleUndoFailure = (
  context: DecisionContext,
  cause: Cause.Cause<typeof UndoFailure.Type>
): DecisionMove =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () => undoUnknown(context),
    onSome: Match.typeTags<typeof UndoFailure.Type>()({
      DecisionConflict: ({ record }) =>
        foldNewer(context, record) ?? stillAccepted("undo-failed", 0),
      DecisionDeliveryFailed: ({ effect, retryable }) =>
        effect === "unknown"
          ? undoUnknown(context)
          : stillAccepted("undo-failed", retryable ? context.undoForMs : 0),
      DecisionRefused: () => stillAccepted("undo-failed", 0),
      UndoTooLate: () => stillAccepted("undo-too-late", 0),
    }),
  });
