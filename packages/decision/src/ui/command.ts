import { Effect } from "effect";
import { Command } from "effect/ui";

import { DecisionActor, DecisionEvent } from "../machine.js";

export class SendDecisionEvent extends Command.Service<SendDecisionEvent>()(
  "decision/SendDecisionEvent",
  { args: { event: DecisionEvent } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* makeSendDecisionEvent() {
      const actor = yield* DecisionActor;

      return ({ event }) => actor.send(event);
    })
  );
}
