import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { AlreadyClosed } from "./already-closed.rejection.ts";
import { RequireDecisionActor } from "./decision-actor.middleware.ts";
import { DecisionNoted } from "./decision-noted.event.ts";
import { DecisionSnoozed } from "./decision-snoozed.event.ts";
import { NotFound } from "./not-found.rejection.ts";
import { SubmissionConflict } from "./submission-conflict.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import {
  CardRecord,
  DecisionId,
  NoteBody,
  PersonTap,
  Revision,
  WriteKey,
} from "./values.ts";

export class NoteDecision extends Domain.Command(
  "NoteDecision",
  {
    target: DecisionId,
    middleware: [RequireDecisionActor],
    input: {
      body: NoteBody,
      idempotencyKey: WriteKey,
      cardRevision: Revision,
      provenance: PersonTap,
    },
    events: [DecisionSnoozed, DecisionNoted],
    rejects: [Unauthorized, NotFound, AlreadyClosed, SubmissionConflict],
    reply: { record: Schema.NullOr(CardRecord) },
  },
  {
    description:
      "Leave a note without answering. Wait up to a day for the desk to respond.",
  }
) {}
