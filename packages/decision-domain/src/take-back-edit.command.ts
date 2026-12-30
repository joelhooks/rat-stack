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
  NoteBody,
  PersonTap,
  Reference,
  Revision,
  Sha256,
  Timestamp,
} from "./values.ts";

export class TakeBackEdit extends Domain.Command(
  "TakeBackEdit",
  {
    target: DecisionId,
    middleware: [RequireDecisionActor],
    input: {
      cardRevision: Revision,
      contentDigest: Sha256,
      contentChangedAt: Schema.optional(Timestamp),
      provenance: PersonTap,
      note: NoteBody,
      editMessageId: Reference,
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
      "Take back the newest outstanding edit in this card’s chat. Supply the original edit message ID and the person’s exact request in note.",
  }
) {}
