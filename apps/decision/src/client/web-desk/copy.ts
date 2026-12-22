import { DateTime } from "effect";

import { Outcome } from "./desk-server.ts";
import type { OutcomeValue } from "./desk-server.ts";
import { Missing } from "./draft.ts";
import type { Bucket, Card, Tab } from "./inbox.ts";
import type { SentAction } from "./message.ts";
import type { SnoozeOption } from "./snooze.ts";

type TabName = typeof Tab.Type;

type ProgressValue = NonNullable<Card["progress"]>;

export const tabLabels = {
  urgent: "Urgent",
  waiting: "Waiting",
  someday: "Someday",
  answered: "Answered",
  news: "News",
} as const satisfies Record<TabName, string>;

export const emptyCopy = {
  urgent: "Nothing urgent.",
  waiting: "Nothing waiting.",
  someday: "Nothing parked for someday.",
  answered: "No answers in the last seven days.",
  news: "No unread news.",
} as const satisfies Record<TabName, string>;

export const bucketLabels = {
  urgent: "Urgent",
  waiting: "Waiting",
  someday: "Someday",
} as const satisfies Record<Bucket, string>;

export const needLabels = {
  decision: "Decision",
  approval: "Approval",
  hands: "Needs your hands",
} as const satisfies Record<Card["need"], string>;

export const snoozeLabels = {
  fourHours: "In 4 hours",
  tomorrow: "Tomorrow, 9 AM",
  nextWeek: "Next Monday, 9 AM",
} as const satisfies Record<typeof SnoozeOption.Type, string>;

export const stageLabels = {
  queued: "Queued",
  in_progress: "In progress",
  done: "Done",
  failed: "Failed",
} as const satisfies Record<ProgressValue["stage"], string>;

export const stepLabels = {
  waiting: "Not started",
  running: "In progress",
  done: "Done",
  failed: "Failed",
} as const satisfies Record<
  NonNullable<ProgressValue["steps"]>[number]["stage"],
  string
>;

export const missingCopy = Missing.match({
  Choice: () => "Choose an answer to confirm.",
  Rows: ({ left }) =>
    left === 1
      ? "1 row still needs a choice."
      : `${String(left)} rows still need a choice.`,
  Guard: () => "Tick the box to confirm.",
});

export const changedCopy =
  "This card changed since you opened it. Read it again and choose.";

const refusalCopy = {
  AlreadyClosed: "This was already answered. The recorded answer is below.",
  ChoicesChanged:
    "This card changed before your answer arrived, so nothing was sent. Read it again and choose.",
  GuardRequired: "Read the exact text and tick the box, then confirm.",
  Incomplete: "Something is missing. Check your choices and try again.",
  NotFound: "This is no longer in your inbox.",
  SpecificsChanged:
    "The exact text changed before your answer arrived, so nothing was sent. Read it again.",
  SubmissionConflict:
    "This card moved on before that arrived. Check it and choose again.",
  Unauthorized: "This sign-in can't do that.",
  UndoTooLate: "It's too late to undo. The work may have started.",
} as const;

export const outcomeCopy = (
  outcome: OutcomeValue,
  action: typeof SentAction.Type
): string | null =>
  Outcome.match(outcome, {
    CardSaved: () => null,
    BulletinSaved: () => null,
    Refused: ({ reason }) => refusalCopy[reason],
    SignedOut: () => "You're signed out, so nothing was saved. Sign in again.",
    Unconfirmed: () =>
      action === "submit"
        ? "Couldn't confirm that your answer arrived. Confirm again. It won't count twice."
        : "Couldn't confirm that went through. Try again.",
  });

export const closedCopy = (title: string) => `"${title}" was closed.`;

export const timeLabel = (at: number, timeZone: string) =>
  DateTime.format(DateTime.makeUnsafe(at), {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    locale: "en-US",
    timeZone,
  }).replaceAll("\u{202F}", " ");
