import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";

import { AnswerReleased } from "./answer-released.event.ts";
import { DecisionAnnotated } from "./decision-annotated.event.ts";
import { DecisionAnswered } from "./decision-answered.event.ts";
import { DecisionCard } from "./decision-card.aggregate.ts";
import { DecisionClosed } from "./decision-closed.event.ts";
import { DecisionNoted } from "./decision-noted.event.ts";
import { DecisionOpened } from "./decision-opened.event.ts";
import { DecisionProposed } from "./decision-proposed.event.ts";
import { DecisionRetiered } from "./decision-retiered.event.ts";
import { DecisionSnoozed } from "./decision-snoozed.event.ts";
import { DecisionTriaged } from "./decision-triaged.event.ts";
import { DecisionUndone } from "./decision-undone.event.ts";
import { DecisionWoken } from "./decision-woken.event.ts";
import { InboxStore } from "./inbox-store.ts";
import { InvestigationStarted } from "./investigation-started.event.ts";
import { ProgressReported } from "./progress-reported.event.ts";
import { SideChatTied } from "./side-chat-tied.event.ts";
import { SnoozeExpired } from "./snooze-expired.event.ts";

export class InboxIndex extends Domain.Projection(
  "InboxIndex",
  {
    from: [DecisionCard],
    key: DecisionCard,
    on: [
      AnswerReleased,
      DecisionAnnotated,
      DecisionAnswered,
      DecisionClosed,
      DecisionNoted,
      DecisionOpened,
      DecisionProposed,
      DecisionRetiered,
      DecisionSnoozed,
      DecisionTriaged,
      DecisionUndone,
      DecisionWoken,
      InvestigationStarted,
      ProgressReported,
      SideChatTied,
      SnoozeExpired,
    ],
  },
  {
    description: "Replay each card's events into the replaceable inbox index.",
  }
) {}

export const InboxIndexLive = InboxIndex.toLayer(
  Effect.gen(function* inboxIndexHandler() {
    const store = yield* InboxStore;

    return Effect.fn("InboxIndex.record")(function* record(batch) {
      for (const { key, event, envelope } of batch) {
        const row = {
          id: key.id,
          stream: envelope.stream,
          seq: envelope.seq,
          event,
        };

        yield* store.recordCards([row]).pipe(
          Effect.catchTag("InvalidInboxInput", (failure) =>
            store.quarantine(row, String(failure.cause).slice(0, 2048))
          ),
          Effect.orDie
        );
      }
    });
  }),
  { batch: { size: 25 } }
);
