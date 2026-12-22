import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { AlreadyClosed } from "./already-closed.rejection.ts";
import { RequireDecisionActor } from "./decision-actor.middleware.ts";
import { DecisionSnoozed } from "./decision-snoozed.event.ts";
import { Incomplete } from "./incomplete.rejection.ts";
import { NotFound } from "./not-found.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import { CardRecord, DecisionId, Timestamp } from "./values.ts";

export class SnoozeDecision extends Domain.Command(
  "SnoozeDecision",
  {
    target: DecisionId,
    middleware: [RequireDecisionActor],
    input: {
      snoozedUntil: Timestamp,
    },
    events: [DecisionSnoozed],
    rejects: [Unauthorized, NotFound, AlreadyClosed, Incomplete],
    reply: { record: Schema.NullOr(CardRecord) },
  },
  {
    description: "Hide a decision until a time. It comes back on its own then.",
  }
) {}
