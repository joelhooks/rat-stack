import { DateTime } from "effect";

import { settlementCopy, stageCopy } from "../badge.js";
import { answerLabel } from "../labels.js";
import type {
  Decision,
  DecisionAnswer,
  DecisionFailureView,
  DecisionNotice,
  DecisionProgress,
  Settlement,
} from "../schema.js";

export const reasonCopy = {
  closed: "This question is already closed.",
  conflict: "The owner holds a different record.",
  "content-changed": "The question changed since you opened it.",
  defect: "Something broke while sending.",
  disabled: "Answering is turned off here.",
  forbidden: "You can't answer this one.",
  "not-offered": "That choice is no longer offered.",
  offline: "You're offline.",
  rejected: "It was turned away.",
  timeout: "No reply came back in time.",
  unavailable: "The service is unavailable.",
  "unexpected-receipt": "The reply didn't match what was sent.",
} as const satisfies Record<
  (typeof DecisionFailureView.Type)["reason"],
  string
>;

export const noticeCopy = {
  "answered-elsewhere": "Answered elsewhere first",
  "check-failed": "The check didn't go through",
  "still-unknown": "Still no record of it",
  "undo-failed": "Couldn't undo",
  "undo-too-late": "Too late to undo",
  "undo-unknown": "Couldn't confirm the undo",
} as const satisfies Record<typeof DecisionNotice.Type, string>;

export const failureCopy = {
  "not-applied": "Not sent.",
  unknown: "Couldn't confirm it sent.",
} as const satisfies Record<
  (typeof DecisionFailureView.Type)["effect"],
  string
>;

export const clockLabel = (at: number, timeZone: string) =>
  DateTime.format(DateTime.makeUnsafe(at), {
    hour: "numeric",
    locale: "en-US",
    minute: "2-digit",
    timeZone,
  }).replaceAll("\u{202F}", " ");

type Progress = typeof DecisionProgress.Type;

export const progressText = ({ stage, steps }: Progress) => {
  const running = steps?.findIndex((step) => step.stage === "running") ?? -1;
  const step = steps?.[running];

  return stage === "in_progress" && step !== undefined
    ? `${step.label} (${running + 1} of ${steps?.length})`
    : stageCopy[stage];
};

export const receiptText = (
  {
    answer,
    at,
    decision,
    settlement,
  }: {
    readonly answer: DecisionAnswer;
    readonly at: number;
    readonly decision: typeof Decision.Type;
    readonly settlement: typeof Settlement.Type;
  },
  timeZone: string
) =>
  [
    answerLabel(decision, answer),
    decision.title,
    `${settlementCopy[settlement]} ${clockLabel(at, timeZone)}`,
  ].join(" · ");
