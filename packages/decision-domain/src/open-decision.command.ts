import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { AlreadyClosed } from "./already-closed.rejection.ts";
import { RequireDecisionActor } from "./decision-actor.middleware.ts";
import { DecisionOpened } from "./decision-opened.event.ts";
import { NotFound } from "./not-found.rejection.ts";
import { SubmissionConflict } from "./submission-conflict.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import {
  Bucket,
  CardDraft,
  CardRecord,
  DecisionId,
  WriteKey,
} from "./values.ts";

export class OpenDecision extends Domain.Command(
  "OpenDecision",
  {
    target: DecisionId,
    middleware: [RequireDecisionActor],
    input: {
      card: Schema.optional(CardDraft),
      bucket: Schema.optional(Bucket),
      idempotencyKey: Schema.optional(WriteKey),
    },
    events: [DecisionOpened],
    rejects: [Unauthorized, NotFound, AlreadyClosed, SubmissionConflict],
    reply: { record: Schema.NullOr(CardRecord) },
  },
  {
    description:
      "Put a decision in front of the person. Send a card to open a new question, or leave it out to open a proposal as written. A bucket here overrides the card's own.",
  }
) {}
