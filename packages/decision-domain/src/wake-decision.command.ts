import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { AlreadyClosed } from "./already-closed.rejection.ts";
import { RequireDecisionActor } from "./decision-actor.middleware.ts";
import { DecisionAnnotated } from "./decision-annotated.event.ts";
import { DecisionWoken } from "./decision-woken.event.ts";
import { NotFound } from "./not-found.rejection.ts";
import { SubmissionConflict } from "./submission-conflict.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import { CardRecord, DecisionId, NoteBody, WriteKey } from "./values.ts";

export class WakeDecision extends Domain.Command(
  "WakeDecision",
  {
    target: DecisionId,
    middleware: [RequireDecisionActor],
    input: {
      summary: Schema.optional(NoteBody).annotate({
        description: "What you found, added to the card as a note",
      }),
      idempotencyKey: Schema.optional(WriteKey),
    },
    events: [DecisionAnnotated, DecisionWoken],
    rejects: [Unauthorized, NotFound, AlreadyClosed, SubmissionConflict],
    reply: { record: Schema.NullOr(CardRecord) },
  },
  {
    description:
      "Put a decision back in front of the person once your investigation is done. Add a summary to leave a note with it. It never moves a card the person snoozed until later.",
  }
) {}
