import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";

import { authorizeRead, visibleRecord } from "./authority.ts";
import { RequireDecisionActor } from "./decision-actor.middleware.ts";
import { DecisionCard } from "./decision-card.aggregate.ts";
import { NotFound } from "./not-found.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import { CardRecord, DecisionId } from "./values.ts";

export class GetDecision extends Domain.Query(
  "GetDecision",
  {
    input: { decisionId: DecisionId },
    success: CardRecord,
    middleware: [RequireDecisionActor],
    rejects: [NotFound, Unauthorized],
  },
  {
    description:
      "Read one decision with its notes, answer and progress. A desk reads only its own cards, a side chat reads only the card it belongs to and a person never sees a proposal.",
  }
) {}

export const GetDecisionLive = GetDecision.toLayer(
  Effect.gen(function* getDecisionHandler() {
    const cards = yield* DecisionCard;

    return Effect.fn("GetDecision.handle")(function* handle({ decisionId }) {
      const { record } = yield* cards.get(decisionId);
      const actor = yield* authorizeRead("GetDecision", record);
      const seen = visibleRecord(actor, record);

      return seen ?? (yield* new NotFound({ id: decisionId, record: null }));
    });
  })
);
