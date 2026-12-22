import { InboxStreamFrame } from "@rat-stack/decision-domain/inbox-stream";
import { Bucket, Timestamp } from "@rat-stack/decision-domain/values";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { Outcome } from "./desk-server.ts";
import { Tab } from "./inbox.ts";
import { SnoozeOption } from "./snooze.ts";

export const SentAction = Schema.Literals([
  "submit",
  "undo",
  "snooze",
  "retier",
  "acknowledge",
]);

const target = { id: Schema.String };

export const DeskMessage = UiSchema.TaggedEnum({
  OpenedLink: {},
  LostLink: {},
  LostSignIn: {},
  ReceivedFrame: { frame: InboxStreamFrame, at: Timestamp },
  Ticked: { at: Timestamp },
  ChoseTab: { tab: Tab },
  ChoseOption: { ...target, value: Schema.String },
  ChoseRowOption: { ...target, row: Schema.String, value: Schema.String },
  TypedNote: { ...target, note: Schema.String },
  TickedGuard: { ...target, checked: Schema.Boolean },
  HashedGuard: {
    ...target,
    contentDigest: Schema.String,
    specificsHash: Schema.String,
  },
  ClickedConfirm: target,
  ClickedUndo: target,
  ClickedAcknowledge: target,
  ChoseSnooze: { ...target, option: SnoozeOption },
  ChoseBucket: { ...target, bucket: Bucket },
  SettledAction: {
    ...target,
    action: SentAction,
    outcome: Outcome,
    at: Timestamp,
  },
});
