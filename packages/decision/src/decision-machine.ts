import { createEffectLogic, setupEffect } from "@xstate/effect";
import { Effect, Exit, Schema } from "effect";
import { types } from "xstate";
import type { SnapshotFrom } from "xstate";

import {
  readFromStore,
  submitThroughTransport,
  undoThroughTransport,
} from "./ports.js";
import {
  Decision,
  DecisionId,
  DecisionIntent,
  DecisionPolicy,
  DecisionRecord,
  Submission,
  UndoRequest,
} from "./schema.js";
import { submissionOf, undoRequestOf } from "./submission.js";
import {
  begin,
  beginAfterFailure,
  canCheck,
  canUndo,
  checkFailed,
  foldNewer,
  foldRecord,
  foldWhileUndoing,
  hydrate,
  reopen,
  retry,
  settleCheck,
  settleFailure,
  settleReceipt,
  settleTimeout,
  settleUndo,
  settleUndoFailure,
  undoUnknown,
} from "./transitions.js";
import type { DecisionContext } from "./transitions.js";

const submitDecision = createEffectLogic({
  effect: ({ input }) => submitThroughTransport(input).pipe(Effect.exit),
  schemas: { input: Submission },
});

const undoDecision = createEffectLogic({
  effect: ({ input }) => undoThroughTransport(input).pipe(Effect.exit),
  schemas: { input: UndoRequest },
});

const checkDecision = createEffectLogic({
  effect: ({ input }) => readFromStore(input.decisionId).pipe(Effect.exit),
  schemas: { input: Schema.Struct({ decisionId: DecisionId }) },
});

export const DecisionMachineInput = Schema.Struct({
  decision: Decision,
  policy: DecisionPolicy,
  record: Schema.optionalKey(DecisionRecord),
});

const eventPayloads = {
  CHECK: Schema.Struct({}),
  OBSERVED: Schema.Struct({ record: DecisionRecord }),
  REOPEN: Schema.Struct({}),
  RETRY: Schema.Struct({}),
  SUBMIT: Schema.Struct({ intent: DecisionIntent }),
  UNDO: Schema.Struct({}),
};

export const DecisionEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("CHECK") }),
  Schema.Struct({ record: DecisionRecord, type: Schema.Literal("OBSERVED") }),
  Schema.Struct({ type: Schema.Literal("REOPEN") }),
  Schema.Struct({ type: Schema.Literal("RETRY") }),
  Schema.Struct({ intent: DecisionIntent, type: Schema.Literal("SUBMIT") }),
  Schema.Struct({ type: Schema.Literal("UNDO") }),
]);

export const decisionMachine = setupEffect({
  actors: { checkDecision, submitDecision, undoDecision },
  delays: { undoWindow: ({ context }) => context.undoForMs },
  schemas: {
    context: types<DecisionContext>(),
    events: eventPayloads,
    input: DecisionMachineInput,
  },
}).createMachine({
  context: ({ input }) => ({
    closedReason: undefined,
    decision: input.decision,
    failure: undefined,
    intent: undefined,
    notice: undefined,
    policy: input.policy,
    progress: undefined,
    receipt: undefined,
    record: input.record,
    undoForMs: 0,
    unsettled: undefined,
  }),
  initial: "hydrating",
  states: {
    accepted: {
      after: {
        undoWindow: ({ context }) =>
          canUndo(context) ? { context: { undoForMs: 0 } } : undefined,
      },
      on: {
        OBSERVED: ({ context, event }) => foldRecord(context, event.record),
        UNDO: ({ context }) =>
          canUndo(context)
            ? { context: { notice: undefined }, target: "undoing" }
            : undefined,
      },
    },
    checking: {
      invoke: {
        input: ({ context }) => ({ decisionId: context.decision.id }),
        onDone: ({ context, event }) =>
          Exit.match(event.output, {
            onFailure: () => checkFailed(context),
            onSuccess: (record) => settleCheck(context, record),
          }),
        onTimeout: ({ context }) => checkFailed(context),
        src: "checkDecision",
        timeout: ({ context }) => context.policy.submitTimeoutMs,
      },
      on: {
        OBSERVED: ({ context, event }) => foldRecord(context, event.record),
      },
    },
    closed: {
      on: {
        OBSERVED: ({ context, event }) => foldNewer(context, event.record),
      },
    },
    deferred: {
      on: {
        OBSERVED: ({ context, event }) => foldRecord(context, event.record),
        REOPEN: ({ context }) => reopen(context),
        SUBMIT: ({ context, event }) => begin(context, event.intent),
      },
    },
    edited: {
      on: {
        OBSERVED: ({ context, event }) => foldRecord(context, event.record),
        REOPEN: ({ context }) => reopen(context),
        SUBMIT: ({ context, event }) => begin(context, event.intent),
      },
    },
    failed: {
      on: {
        CHECK: ({ context }) =>
          canCheck(context)
            ? { context: { notice: undefined }, target: "checking" }
            : undefined,
        OBSERVED: ({ context, event }) => foldRecord(context, event.record),
        RETRY: ({ context }) => retry(context),
        SUBMIT: ({ context, event }) =>
          beginAfterFailure(context, event.intent),
      },
    },
    hydrating: {
      always: ({ context }) => hydrate(context),
    },
    idle: {
      on: {
        OBSERVED: ({ context, event }) => foldRecord(context, event.record),
        SUBMIT: ({ context, event }) => begin(context, event.intent),
      },
    },
    submitting: {
      invoke: {
        input: ({ context }) => {
          if (context.intent === undefined) {
            throw new Error("A submission needs an intent");
          }

          return submissionOf(context.decision, context.intent);
        },
        onDone: ({ context, event }) =>
          Exit.match(event.output, {
            onFailure: (cause) => settleFailure(context, cause),
            onSuccess: (receipt) => settleReceipt(context, receipt),
          }),
        onTimeout: ({ context }) => settleTimeout(context),
        src: "submitDecision",
        timeout: ({ context }) => context.policy.submitTimeoutMs,
      },
      on: {
        OBSERVED: ({ context, event }) => foldRecord(context, event.record),
      },
    },
    undoing: {
      invoke: {
        input: ({ context }) => undoRequestOf(context.decision),
        onDone: ({ context, event }) =>
          Exit.match(event.output, {
            onFailure: (cause) => settleUndoFailure(context, cause),
            onSuccess: (receipt) => settleUndo(context, receipt),
          }),
        onTimeout: ({ context }) => undoUnknown(context),
        src: "undoDecision",
        timeout: ({ context }) => context.policy.submitTimeoutMs,
      },
      on: {
        OBSERVED: ({ context, event }) =>
          foldWhileUndoing(context, event.record),
      },
    },
  },
});

export type DecisionSnapshot = SnapshotFrom<typeof decisionMachine>;
