import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { AlreadyClosed } from "./already-closed.rejection.ts";
import { ChoicesChanged } from "./choices-changed.rejection.ts";
import { RequireDecisionActor } from "./decision-actor.middleware.ts";
import { DecisionAnswered } from "./decision-answered.event.ts";
import { GuardRequired } from "./guard-required.rejection.ts";
import { Incomplete } from "./incomplete.rejection.ts";
import { NotFound } from "./not-found.rejection.ts";
import { SideChatTaken } from "./side-chat-taken.rejection.ts";
import { SideChatTied } from "./side-chat-tied.event.ts";
import { SpecificsChanged } from "./specifics-changed.rejection.ts";
import { SubmissionConflict } from "./submission-conflict.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import {
  AnswerInput,
  CardRecord,
  DecisionId,
  PersonTap,
  SideChatRef,
} from "./values.ts";

export class SubmitDecision extends Domain.Command(
  "SubmitDecision",
  {
    target: DecisionId,
    middleware: [RequireDecisionActor],
    input: {
      ...AnswerInput.fields,
      provenance: PersonTap,
      tieSideChat: Schema.optional(SideChatRef),
    },
    events: [SideChatTied, DecisionAnswered],
    rejects: [
      Unauthorized,
      NotFound,
      AlreadyClosed,
      SpecificsChanged,
      ChoicesChanged,
      GuardRequired,
      Incomplete,
      SubmissionConflict,
      SideChatTaken,
    ],
    reply: { record: Schema.NullOr(CardRecord) },
  },
  {
    description:
      "Record a signed-in person's tap or their words from the bound chat on an unguarded, reversible decision. Repeating the same submission key and content changes nothing.",
  }
) {}
