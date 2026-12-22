import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { AlreadyClosed } from "./already-closed.rejection.ts";
import { RequireDecisionActor } from "./decision-actor.middleware.ts";
import { DecisionClosed } from "./decision-closed.event.ts";
import { NotFound } from "./not-found.rejection.ts";
import { SubmissionConflict } from "./submission-conflict.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import {
  CardRecord,
  CloseReason,
  Closing,
  DecisionId,
  WriteKey,
} from "./values.ts";

export class CloseDecision extends Domain.Command(
  "CloseDecision",
  {
    target: DecisionId,
    middleware: [RequireDecisionActor],
    input: {
      reason: CloseReason,
      quote: Closing.fields.quote,
      idempotencyKey: Schema.optional(WriteKey),
    },
    events: [DecisionClosed],
    rejects: [Unauthorized, NotFound, AlreadyClosed, SubmissionConflict],
    reply: { record: Schema.NullOr(CardRecord) },
  },
  {
    description:
      "Close a question that no longer needs an answer. An answered card cannot be closed over.",
  }
) {}
