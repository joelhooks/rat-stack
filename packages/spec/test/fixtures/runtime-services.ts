import { NodeCrypto, NodeServices } from "@effect/platform-node";
import { Effect, Layer, Schedule } from "effect";

export const eventually = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  until: (value: A) => boolean
) =>
  effect.pipe(
    Effect.repeat({ schedule: Schedule.spaced("25 millis"), until }),
    Effect.timeout("15 seconds")
  );

export const localServices = Layer.merge(
  NodeServices.layer,
  NodeCrypto.layerSecureRandom
);
