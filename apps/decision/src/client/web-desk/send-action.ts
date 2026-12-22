import { Clock, Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { DeskServer, PersonAction } from "./desk-server.ts";
import { DeskMessage } from "./message.ts";
import type { SentAction } from "./message.ts";

const sentActions: Readonly<
  Record<(typeof PersonAction.Type)["_tag"], typeof SentAction.Type>
> = {
  SubmitDecision: "submit",
  UndoDecision: "undo",
  SnoozeDecision: "snooze",
  RetierDecision: "retier",
  AckBulletin: "acknowledge",
};

export const sentActionOf = ({ _tag: name }: typeof PersonAction.Type) =>
  sentActions[name];

export class SendAction extends Command.Service<SendAction>()(
  "web-desk/SendAction",
  {
    args: { id: Schema.String, action: PersonAction },
    success: DeskMessage.cases.SettledAction,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* makeSendAction() {
      const server = yield* DeskServer;

      return Effect.fnUntraced(function* sendAction({ action, id }) {
        const outcome = yield* server.act(id, action);

        return DeskMessage.SettledAction({
          id,
          action: sentActionOf(action),
          outcome,
          at: yield* Clock.currentTimeMillis,
        });
      });
    })
  );
}
