import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { RequireDecisionActor } from "./decision-actor.middleware.ts";
import { DecisionAnnotated } from "./decision-annotated.event.ts";
import { DecisionWoken } from "./decision-woken.event.ts";
import { NotFound } from "./not-found.rejection.ts";
import { SubmissionConflict } from "./submission-conflict.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import { CardRecord, DecisionId, NoteBody, WriteKey } from "./values.ts";

export class AnnotateDecision extends Domain.Command(
  "AnnotateDecision",
  {
    target: DecisionId,
    middleware: [RequireDecisionActor],
    input: {
      body: NoteBody,
      wake: Schema.optional(Schema.Boolean).annotate({
        description:
          "Also put the card back in front of the person if it is waiting on an investigation",
      }),
      idempotencyKey: Schema.optional(WriteKey),
    },
    events: [DecisionAnnotated, DecisionWoken],
    rejects: [Unauthorized, NotFound, SubmissionConflict],
    reply: { record: Schema.NullOr(CardRecord) },
  },
  {
    description:
      "Add a note to a decision. Notes are only ever added and never make an answer stale. Set wake to true when your investigation is finished.",
  }
) {}
