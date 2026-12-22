import { Clock, DateTime, Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { DeskServer, PersonAction } from "./desk-server.ts";
import { DeskMessage } from "./message.ts";
import { SnoozeOption, snoozeUntil } from "./snooze.ts";

export class SnoozeCard extends Command.Service<SnoozeCard>()(
  "web-desk/SnoozeCard",
  {
    args: {
      id: Schema.String,
      option: SnoozeOption,
      timeZone: Schema.NonEmptyString,
    },
    success: DeskMessage.cases.SettledAction,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* makeSnoozeCard() {
      const server = yield* DeskServer;

      return Effect.fnUntraced(function* snoozeCard({ id, option, timeZone }) {
        const snoozedUntil = snoozeUntil(option, yield* DateTime.now, timeZone);

        const outcome = yield* server.act(
          id,
          PersonAction.cases.SnoozeDecision.make({ snoozedUntil })
        );

        return DeskMessage.SettledAction({
          id,
          action: "snooze",
          outcome,
          at: yield* Clock.currentTimeMillis,
        });
      });
    })
  );
}
