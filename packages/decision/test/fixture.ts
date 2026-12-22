import type { Decision, DecisionAnswer } from "../src/index.js";
import { DecisionIntent, DecisionRecord, SubmitReceipt } from "../src/index.js";
import type { DecisionEvent } from "../src/machine.js";

export const decision: typeof Decision.Type = {
  axes: [
    {
      key: "verdict",
      label: "Verdict",
      options: [
        { label: "Approve", receiptLabel: "Approved", value: "approve" },
        { label: "Decline", receiptLabel: "Declined", value: "decline" },
      ],
      suggest: "approve",
    },
  ],
  id: "fixture-question-1",
  revision: 0,
  title: "Send to #general",
  why: "The draft is ready.",
};

export const surveyDecision: typeof Decision.Type = {
  ...decision,
  axes: [
    ...decision.axes,
    {
      key: "audience",
      label: "Audience",
      options: [
        { label: "Everyone", value: "everyone" },
        { label: "Testers", value: "testers" },
      ],
    },
  ],
  rows: [
    {
      key: "first-item",
      label: "First item",
      options: [
        { label: "Keep", value: "keep" },
        { label: "Drop", value: "drop" },
      ],
    },
  ],
};

export const policy = { replaySafe: false, submitTimeoutMs: 120_000 };

export const replaySafePolicy = { ...policy, replaySafe: true };

export const answer = (verdict: "approve" | "decline"): DecisionAnswer =>
  DecisionIntent.cases.Answer.make({ values: { verdict } });

export const later = DecisionIntent.cases.Defer.make({ until: null });

export const edit = DecisionIntent.cases.Edit.make({
  mode: "replace",
  text: "Send to #general: ",
});

export const submit = (
  intent: typeof DecisionIntent.Type
): typeof DecisionEvent.Type => ({ intent, type: "SUBMIT" });

export const observed = (
  record: typeof DecisionRecord.Type
): typeof DecisionEvent.Type => ({ record, type: "OBSERVED" });

export const admitted = (undoForMs = 0) =>
  SubmitReceipt.cases.Accepted.make({
    at: 0,
    settlement: "admitted",
    undoForMs,
  });

export const answered = (
  verdict: "approve" | "decline",
  revision = 0,
  undoForMs = 0
) =>
  DecisionRecord.cases.Answered.make({
    at: 0,
    intent: answer(verdict),
    revision,
    undoForMs,
  });

export const opened = (revision: number) =>
  DecisionRecord.cases.Open.make({
    decision: { ...decision, revision },
    revision,
  });
