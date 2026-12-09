import { Config, Effect, Option } from "effect";

export const generateForCommand = Effect.fnUntraced(
  function* generateForCommand<E, R>(generate: Effect.Effect<void, E, R>) {
    const hash = yield* Config.option(Config.String("TURBO_HASH"));

    if (Option.getOrElse(hash, () => "") === "") {
      yield* generate;
    }
  }
);
