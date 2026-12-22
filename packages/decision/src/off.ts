import { Effect, Layer, Stream } from "effect";

import { DecisionDeliveryFailed } from "./failures/index.js";
import { DecisionStore, DecisionTransport } from "./ports.js";

export { plainTextPrompt } from "./labels.js";

const disabled = () =>
  Effect.fail(
    new DecisionDeliveryFailed({
      effect: "not-applied",
      reason: "disabled",
      retryable: false,
    })
  );

export const disabledDecisionLayer = Layer.mergeAll(
  Layer.succeed(
    DecisionTransport,
    DecisionTransport.of({
      submit: Effect.fn("DisabledDecision.submit")(disabled),
      undo: Effect.fn("DisabledDecision.undo")(disabled),
    })
  ),
  Layer.succeed(
    DecisionStore,
    DecisionStore.of({
      changes: () => Stream.empty,
      read: Effect.fn("DisabledDecision.read")(() => Effect.succeedNone),
    })
  )
);
