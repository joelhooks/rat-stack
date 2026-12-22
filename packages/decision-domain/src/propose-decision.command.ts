import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { RequireDecisionActor } from "./decision-actor.middleware.ts";
import { DecisionProposed } from "./decision-proposed.event.ts";
import { SubmissionConflict } from "./submission-conflict.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import { CardRecord, DecisionId, ProposalDraft, WriteKey } from "./values.ts";

export class ProposeDecision extends Domain.Command(
  "ProposeDecision",
  {
    target: DecisionId,
    middleware: [RequireDecisionActor],
    input: {
      card: ProposalDraft,
      idempotencyKey: Schema.optional(WriteKey),
    },
    events: [DecisionProposed],
    rejects: [Unauthorized, SubmissionConflict],
    reply: { record: Schema.NullOr(CardRecord) },
  },
  {
    description:
      "Suggest a decision for Switchboard to consider. The card stays hidden from the person until Switchboard opens it, and the proposing desk owns the work.",
  }
) {}
