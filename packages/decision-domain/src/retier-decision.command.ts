import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { AlreadyClosed } from "./already-closed.rejection.ts";
import { RequireDecisionActor } from "./decision-actor.middleware.ts";
import { DecisionRetiered } from "./decision-retiered.event.ts";
import { NotFound } from "./not-found.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import { Bucket, CardRecord, DecisionId } from "./values.ts";

export class RetierDecision extends Domain.Command(
  "RetierDecision",
  {
    target: DecisionId,
    middleware: [RequireDecisionActor],
    input: {
      bucket: Bucket,
    },
    events: [DecisionRetiered],
    rejects: [Unauthorized, NotFound, AlreadyClosed],
    reply: { record: Schema.NullOr(CardRecord) },
  },
  {
    description:
      "Move a decision to the bucket the person chose. Switchboard cannot move it afterwards.",
  }
) {}
