import { DecisionCard } from "@rat-stack/decision-domain/decision-card.aggregate";
import { ExpireSnooze } from "@rat-stack/decision-domain/expire-snooze.command";
import { ReleaseAnswer } from "@rat-stack/decision-domain/release-answer.command";
import type { CardRecord } from "@rat-stack/decision-domain/values";
import { Clock, Effect } from "effect";

import { InboxArchive } from "./inbox-sql.ts";

type Card = typeof CardRecord.Type;

const overdueCommand = ({ answer, snoozedUntil, state }: Card) => {
  if (state === "snoozed" && snoozedUntil !== undefined) {
    return new ExpireSnooze({ snoozedUntil });
  }

  return state === "answered" && answer !== undefined
    ? new ReleaseAnswer({ submissionKey: answer.submissionKey })
    : undefined;
};

export const deadlineSweep = Effect.gen(function* deadlineSweep() {
  const archive = yield* InboxArchive;
  const cards = yield* DecisionCard;

  const settle = Effect.fnUntraced(
    function* settle(card: Card) {
      const command = overdueCommand(card);

      if (command === undefined) {
        return 0;
      }

      const { events } = yield* cards.send(card.id, command);

      return events.length;
    },
    (settled, { id }) =>
      settled.pipe(
        Effect.catchCause(() =>
          Effect.logError("An overdue card was left for the next sweep", {
            id,
          }).pipe(Effect.as(0))
        )
      )
  );

  return Effect.fn("DeadlineSweep.run")(function* sweep() {
    const due = yield* archive.due(yield* Clock.currentTimeMillis);
    const settled = yield* Effect.forEach(due, settle, { concurrency: 4 });

    return settled.reduce((total, events) => total + events, 0);
  });
});
