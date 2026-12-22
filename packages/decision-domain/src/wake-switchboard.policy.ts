import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";

import { AnswerReleased } from "./answer-released.event.ts";
import { DecisionCard } from "./decision-card.aggregate.ts";
import { WakeDelivery } from "./wake-delivery.external.ts";
import { wakeOf } from "./wake-schedule.ts";

export class WakeSwitchboard extends Domain.Policy(
  "WakeSwitchboard",
  { from: DecisionCard, on: [AnswerReleased] },
  {
    description:
      "Wake Switchboard when an answer becomes final. Nothing else on a card wakes anyone.",
  }
) {}

export const WakeSwitchboardLive = WakeSwitchboard.toLayer(
  Effect.gen(function* wakeSwitchboardHandler() {
    const delivery = yield* WakeDelivery;

    return Effect.fn("WakeSwitchboard.wake")(({ event }) =>
      delivery.wake(wakeOf(event))
    );
  })
);
