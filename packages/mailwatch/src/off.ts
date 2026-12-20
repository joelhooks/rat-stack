import { Console, Effect } from "effect";
import { Command } from "effect/cli";

const tick = Command.make(
  "tick",
  {},
  Effect.fn("Mailwatch.disabled.tick")(function* tick() {
    yield* Console.log(JSON.stringify({ watches: 0, disabled: true }));
  })
);

export const mailwatchCommand = Command.make("mailwatch").pipe(
  Command.withSubcommands([tick])
);

export const runMailwatch = Command.runWith(mailwatchCommand, {
  version: "0.1.0",
});
