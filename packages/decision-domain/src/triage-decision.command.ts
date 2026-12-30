import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { AlreadyClosed } from "./already-closed.rejection.ts";
import { RequireDecisionActor } from "./decision-actor.middleware.ts";
import { DecisionTriaged } from "./decision-triaged.event.ts";
import { NotFound } from "./not-found.rejection.ts";
import { SubmissionConflict } from "./submission-conflict.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import {
  Bucket,
  CardPatch,
  CardRecord,
  DecisionId,
  WriteKey,
} from "./values.ts";

export class TriageDecision extends Domain.Command(
  "TriageDecision",
  {
    target: DecisionId,
    middleware: [RequireDecisionActor],
    input: {
      patch: CardPatch,
      personEditsSeen: Schema.optional(Schema.Natural),
      idempotencyKey: Schema.optional(WriteKey),
    },
    events: [DecisionTriaged],
    rejects: [Unauthorized, NotFound, AlreadyClosed, SubmissionConflict],
    reply: {
      record: Schema.NullOr(CardRecord),
      heldBucket: Schema.NullOr(Bucket),
    },
  },
  {
    description:
      "Edit a decision or move it between buckets. A card the person placed or snoozed keeps its bucket, and the reply says which bucket was held back.",
  }
) {}
