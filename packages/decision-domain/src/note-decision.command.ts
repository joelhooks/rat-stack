import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { AlreadyClosed } from "./already-closed.rejection.ts";
import { RequireDecisionActor } from "./decision-actor.middleware.ts";
import { DecisionClosed } from "./decision-closed.event.ts";
import { DecisionNoted } from "./decision-noted.event.ts";
import { DecisionSnoozed } from "./decision-snoozed.event.ts";
import { Incomplete } from "./incomplete.rejection.ts";
import { NotFound } from "./not-found.rejection.ts";
import { SideChatTaken } from "./side-chat-taken.rejection.ts";
import { SideChatTied } from "./side-chat-tied.event.ts";
import { SubmissionConflict } from "./submission-conflict.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import {
  CardRecord,
  DecisionId,
  NoteBody,
  PersonTap,
  SideChatRef,
  Revision,
  Timestamp,
  WriteKey,
} from "./values.ts";

export class NoteDecision extends Domain.Command(
  "NoteDecision",
  {
    target: DecisionId,
    middleware: [RequireDecisionActor],
    input: {
      body: NoteBody,
      close: Schema.optional(Schema.Boolean),
      contentChangedAt: Schema.optional(Timestamp),
      idempotencyKey: WriteKey,
      cardRevision: Revision,
      provenance: PersonTap,
      tieSideChat: Schema.optional(SideChatRef),
    },
    events: [SideChatTied, DecisionSnoozed, DecisionNoted, DecisionClosed],
    rejects: [
      Unauthorized,
      NotFound,
      AlreadyClosed,
      SubmissionConflict,
      SideChatTaken,
      Incomplete,
    ],
    reply: { record: Schema.NullOr(CardRecord) },
  },
  {
    description:
      "Leave a note without answering. Wait up to a day for the desk, or withdraw without approval with close and verified chat provenance.",
  }
) {}
