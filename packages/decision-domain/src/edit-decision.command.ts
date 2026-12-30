import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { AlreadyClosed } from "./already-closed.rejection.ts";
import { RequireDecisionActor } from "./decision-actor.middleware.ts";
import { DecisionTriaged } from "./decision-triaged.event.ts";
import { Incomplete } from "./incomplete.rejection.ts";
import { NotFound } from "./not-found.rejection.ts";
import { SubmissionConflict } from "./submission-conflict.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import {
  CardRecord,
  DecisionId,
  EditPatch,
  NoteBody,
  PersonTap,
  Revision,
  Sha256,
  Timestamp,
} from "./values.ts";

export class EditDecision extends Domain.Command(
  "EditDecision",
  {
    target: DecisionId,
    middleware: [RequireDecisionActor],
    input: {
      cardRevision: Revision,
      contentDigest: Sha256,
      contentChangedAt: Schema.optional(Timestamp),
      provenance: PersonTap,
      note: NoteBody,
      patch: EditPatch,
    },
    events: [DecisionTriaged],
    rejects: [
      Unauthorized,
      NotFound,
      AlreadyClosed,
      SubmissionConflict,
      Incomplete,
    ],
    reply: { record: Schema.NullOr(CardRecord) },
  },
  {
    description:
      "Edit an unguarded decision using the person's own message in its bound chat. Approval and hands-on requests cannot be edited. Keep the exact words in note. Drop a choice by value only when two real options remain.",
  }
) {}
