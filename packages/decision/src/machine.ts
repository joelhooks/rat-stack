import { watchActor } from "@rat-stack/capability/actor-watch";
import { createEffectActor, send, snapshots } from "@xstate/effect";
import { Context, Effect, Layer, Stream } from "effect";

import { decisionMachine } from "./decision-machine.js";
import type {
  DecisionEvent,
  DecisionMachineInput,
} from "./decision-machine.js";
import { DecisionStore } from "./ports.js";
import type { DecisionView } from "./view.js";
import { viewOf } from "./view.js";

export {
  DecisionEvent,
  DecisionMachineInput,
  decisionMachine,
} from "./decision-machine.js";

export type { DecisionSnapshot } from "./decision-machine.js";

type MachineInput = typeof DecisionMachineInput.Type;

export const startDecision = Effect.fn("startDecision")(function* startDecision(
  input: MachineInput
) {
  const store = yield* DecisionStore;
  const actor = yield* createEffectActor(decisionMachine, { input });
  yield* watchActor("decisionMachine", actor);

  yield* store.changes(input.decision.id).pipe(
    Stream.runForEach((record) => send(actor, { record, type: "OBSERVED" })),
    Effect.forkScoped
  );

  return actor;
});

export class DecisionActor extends Context.Service<
  DecisionActor,
  {
    readonly send: (event: typeof DecisionEvent.Type) => Effect.Effect<void>;
    readonly views: Stream.Stream<typeof DecisionView.Type>;
  }
>()("@rat-stack/decision/machine/DecisionActor") {
  static readonly layer = (input: MachineInput) =>
    Layer.effect(
      DecisionActor,
      Effect.gen(function* makeDecisionActor() {
        const actor = yield* startDecision(input);

        return DecisionActor.of({
          send: Effect.fn("DecisionActor.send")((event) => send(actor, event)),
          views: snapshots(actor).pipe(Stream.map(viewOf)),
        });
      })
    );
}
