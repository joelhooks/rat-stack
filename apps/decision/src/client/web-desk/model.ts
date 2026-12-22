import { Timestamp } from "@rat-stack/decision-domain/values";
import { Schema } from "effect";

import { Draft } from "./draft.ts";
import { emptyInbox, Inbox, Tab } from "./inbox.ts";
import { SentAction } from "./message.ts";

export const DeskProps = Schema.Struct({
  session: Schema.NonEmptyString.annotate({
    description: "Random for each page load. It keeps submission keys apart.",
  }),
  timeZone: Schema.NonEmptyString.annotate({
    description: "IANA time zone for the times on the page",
  }),
});

export const DeskModel = Schema.Struct({
  link: Schema.Literals(["connecting", "open", "lost", "signedOut"]),
  loaded: Schema.Boolean,
  inbox: Inbox,
  now: Timestamp,
  tab: Tab,
  drafts: Schema.Record(Schema.String, Draft),
  attempts: Schema.Natural,
  sending: Schema.Record(Schema.String, SentAction),
  notices: Schema.Record(Schema.String, Schema.String),
  announcement: Schema.NullOr(Schema.String),
});

export type DeskModelValue = typeof DeskModel.Type;

export const initialDesk: DeskModelValue = {
  link: "connecting",
  loaded: false,
  inbox: emptyInbox,
  now: 0,
  tab: "urgent",
  drafts: {},
  attempts: 0,
  sending: {},
  notices: {},
  announcement: null,
};
