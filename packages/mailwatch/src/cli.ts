import { Console, Effect, Result } from "effect";
import { Command } from "effect/cli";

import { tickAll } from "./tick.ts";

const tick = Command.make(
  "tick",
  {},
  Effect.fn("Mailwatch.cli.tick")(function* tick() {
    const results = yield* tickAll();
    const failed = results.flat().filter(Result.isFailure);
    yield* Console.log(
      JSON.stringify({
        watches: results.length,
        failed: failed.map(({ failure }) => failure.reason),
      })
    );
    const [first] = failed;

    if (first !== undefined) {
      return yield* first.failure;
    }

    return yield* Effect.void;
  })
);

export const mailwatchCommand = Command.make("mailwatch").pipe(
  Command.withSubcommands([tick])
);

export const runMailwatch = Command.runWith(mailwatchCommand, {
  version: "0.1.0",
});
