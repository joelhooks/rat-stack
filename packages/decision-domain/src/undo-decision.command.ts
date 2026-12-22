import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { AlreadyClosed } from "./already-closed.rejection.ts";
import { RequireDecisionActor } from "./decision-actor.middleware.ts";
import { DecisionUndone } from "./decision-undone.event.ts";
import { NotFound } from "./not-found.rejection.ts";
import { SubmissionConflict } from "./submission-conflict.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import { UndoTooLate } from "./undo-too-late.rejection.ts";
import { CardRecord, DecisionId, SubmissionKey } from "./values.ts";

export class UndoDecision extends Domain.Command(
  "UndoDecision",
  {
    target: DecisionId,
    middleware: [RequireDecisionActor],
    input: {
      submissionKey: SubmissionKey,
    },
    events: [DecisionUndone],
    rejects: [
      Unauthorized,
      NotFound,
      AlreadyClosed,
      SubmissionConflict,
      UndoTooLate,
    ],
    reply: { record: Schema.NullOr(CardRecord) },
  },
  {
    description:
      "Take back an answer before its undo window closes. The question reopens at a higher revision and nobody is woken for it.",
  }
) {}
