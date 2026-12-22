import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { DecisionAnswered } from "./decision-answered.event.ts";
import { DecisionCard } from "./decision-card.aggregate.ts";
import { DecisionSnoozed } from "./decision-snoozed.event.ts";
import { DecisionUndone } from "./decision-undone.event.ts";
import { ExpireSnooze } from "./expire-snooze.command.ts";
import { InvestigationStarted } from "./investigation-started.event.ts";
import { ReleaseAnswer } from "./release-answer.command.ts";
import { WakeStep, wakeStepOf } from "./wake-schedule.ts";

export class CardDeadlines extends Domain.Policy(
  "CardDeadlines",
  {
    from: DecisionCard,
    on: [
      DecisionAnswered,
      DecisionUndone,
      DecisionSnoozed,
      InvestigationStarted,
    ],
  },
  {
    description:
      "Arm the end of each undo window and each snooze on the card's own alarm, and disarm an answer that is undone.",
  }
) {}

const isSleep = Schema.is(
  Schema.Union([DecisionSnoozed, InvestigationStarted])
);

const releaseId = (submissionKey: string) => `release:${submissionKey}`;

export const CardDeadlinesLive = CardDeadlines.toLayer(
  Effect.gen(function* cardDeadlinesHandler() {
    const cards = yield* DecisionCard;

    return Effect.fn("CardDeadlines.arm")(function* arm({ source, event }) {
      if (isSleep(event)) {
        const { snoozedUntil } = event;

        yield* cards.schedule(source, new ExpireSnooze({ snoozedUntil }), {
          at: DateTime.makeUnsafe(snoozedUntil),
          commandId: "expire-snooze",
        });

        return;
      }

      yield* WakeStep.match(wakeStepOf(event), {
        Schedule: ({ wake: { executableAt, submissionKey } }) =>
          Effect.asVoid(
            cards.schedule(source, new ReleaseAnswer({ submissionKey }), {
              at: DateTime.makeUnsafe(executableAt),
              commandId: releaseId(submissionKey),
            })
          ),
        Cancel: ({ submissionKey }) =>
          cards.unschedule(source, releaseId(submissionKey)).pipe(
            Effect.catchTags({
              AlreadyCancelled: () => Effect.void,
              AlreadyExecuted: () => Effect.void,
              NotScheduled: () => Effect.void,
            })
          ),
        Ignore: () => Effect.void,
      });
    });
  })
);
