import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { AlreadyClosed } from "./already-closed.rejection.ts";
import { RequireDecisionActor } from "./decision-actor.middleware.ts";
import { Incomplete } from "./incomplete.rejection.ts";
import { InvestigationStarted } from "./investigation-started.event.ts";
import { NotFound } from "./not-found.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import { CardRecord, DecisionId, SideChatRef, Timestamp } from "./values.ts";

export class SleepForInvestigation extends Domain.Command(
  "SleepForInvestigation",
  {
    target: DecisionId,
    middleware: [RequireDecisionActor],
    input: {
      sideChatRef: SideChatRef,
      wakeBy: Schema.optional(Timestamp).annotate({
        description:
          "When the card comes back even if the side chat never reports. Defaults to one hour.",
      }),
    },
    events: [InvestigationStarted],
    rejects: [Unauthorized, NotFound, AlreadyClosed, Incomplete],
    reply: { record: Schema.NullOr(CardRecord) },
  },
  {
    description:
      "Hand a decision to its side chat and take it out of the queue until that chat wakes it. It comes back by itself if the chat never does.",
  }
) {}
