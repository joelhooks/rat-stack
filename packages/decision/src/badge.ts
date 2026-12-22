import type { DecisionProgress, Settlement } from "./schema.js";
import { DecisionView } from "./view.js";

type Progress = typeof DecisionProgress.Type;

export interface DecisionBadge {
  readonly label: string;
  readonly tone: "active" | "attention" | "problem" | "settled";
}

const openBadge = ({
  decision,
}: Pick<typeof DecisionView.cases.Idle.Type, "decision">): DecisionBadge => ({
  label: decision.kind === "question" ? "Needs an answer" : "Needs approval",
  tone: "attention",
});

export const stageCopy = {
  completed: "Done",
  failed: "Didn't finish",
  in_progress: "In progress",
  queued: "Queued",
} as const satisfies Record<Progress["stage"], string>;

const stageTone = {
  completed: "settled",
  failed: "problem",
  in_progress: "active",
  queued: "active",
} as const satisfies Record<Progress["stage"], DecisionBadge["tone"]>;

export const settlementCopy = {
  admitted: "Sent",
  recorded: "Recorded",
} as const satisfies Record<typeof Settlement.Type, string>;

export const badgeOf = DecisionView.match({
  Accepted: ({ progress, settlement }): DecisionBadge =>
    progress === null
      ? { label: settlementCopy[settlement], tone: "settled" }
      : { label: stageCopy[progress.stage], tone: stageTone[progress.stage] },
  Checking: (): DecisionBadge => ({ label: "Checking…", tone: "active" }),
  Closed: (): DecisionBadge => ({ label: "Closed", tone: "settled" }),
  Deferred: (): DecisionBadge => ({ label: "Later", tone: "settled" }),
  Edited: openBadge,
  Failed: ({ failure }): DecisionBadge => ({
    label: failure.effect === "unknown" ? "Not confirmed" : "Not sent",
    tone: "problem",
  }),
  Idle: openBadge,
  Submitting: (): DecisionBadge => ({ label: "Sending…", tone: "active" }),
  Undoing: (): DecisionBadge => ({ label: "Undoing…", tone: "active" }),
});
