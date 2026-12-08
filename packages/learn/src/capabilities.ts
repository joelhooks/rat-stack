import { implement } from "@rat-stack/capability/implement";
import {
  learnCardContract,
  learnDeckContract,
  learnNextContract,
  learnRecordContract,
} from "@rat-stack/core/learn";
import { Clock, Effect } from "effect";

import { Learner } from "./learner.js";
import { presentCard } from "./presentation.js";

export const learnDeck = implement(learnDeckContract, ({ index }) =>
  Learner.use((learner) =>
    learner.deck.pipe(
      Effect.map((cards) =>
        index === true
          ? {
              index: cards.map(
                ({ claim, id, kind, prerequisites, routePath }) => ({
                  claim,
                  id,
                  kind,
                  prerequisites,
                  routePath,
                })
              ),
              version: 1 as const,
            }
          : { cards, version: 1 as const }
      )
    )
  )
);

export const learnCard = implement(learnCardContract, ({ id, depth }) =>
  Learner.use((learner) =>
    Effect.map(learner.card(id), (card) => presentCard(card, depth))
  )
);

export const learnNext = implement(learnNextContract, ({ progress, context }) =>
  Effect.gen(function* selectNext() {
    const selectedContext = context ?? {
      at: yield* Clock.currentTimeMillis,
      ids: [],
    };

    return yield* Learner.use((learner) =>
      learner.next(progress, selectedContext)
    );
  })
);

export const learnRecord = implement(
  learnRecordContract,
  ({ progress, event }) =>
    Learner.use((learner) => learner.record(progress, event))
);

export const learnCapabilities = [
  learnDeck,
  learnCard,
  learnNext,
  learnRecord,
] as const;
