import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { AlreadyClosed } from "./already-closed.rejection.ts";
import { ChoicesChanged } from "./choices-changed.rejection.ts";
import { RequireDecisionActor } from "./decision-actor.middleware.ts";
import { DecisionAnswered } from "./decision-answered.event.ts";
import { GuardRequired } from "./guard-required.rejection.ts";
import { Incomplete } from "./incomplete.rejection.ts";
import { NotFound } from "./not-found.rejection.ts";
import { SpecificsChanged } from "./specifics-changed.rejection.ts";
import { SubmissionConflict } from "./submission-conflict.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import { AnswerInput, CardRecord, DecisionId, PersonTap } from "./values.ts";

export class SubmitDecision extends Domain.Command(
  "SubmitDecision",
  {
    target: DecisionId,
    middleware: [RequireDecisionActor],
    input: {
      ...AnswerInput.fields,
      provenance: PersonTap,
    },
    events: [DecisionAnswered],
    rejects: [
      Unauthorized,
      NotFound,
      AlreadyClosed,
      SpecificsChanged,
      ChoicesChanged,
      GuardRequired,
      Incomplete,
      SubmissionConflict,
    ],
    reply: { record: Schema.NullOr(CardRecord) },
  },
  {
    description:
      "Record a person's own answer from their tap on the card. Nobody else can answer, and words typed in a chat or terminal are not an answer. Repeating the same submission key and content changes nothing.",
  }
) {}
