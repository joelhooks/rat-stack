import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";

import { CatalogStore } from "../Catalog/CatalogStore.ts";
import { FeedbackDismissed } from "./DismissFeedback.command.ts";
import { Feedback } from "./Feedback.aggregate.ts";
import { FeedbackReported } from "./RecordFeedback.command.ts";
import { FeedbackResolved } from "./ResolveFeedback.command.ts";

export class FeedbackIndex extends Domain.Projection(
  "FeedbackIndex",
  {
    from: [Feedback],
    key: Feedback,
    on: [FeedbackReported, FeedbackResolved, FeedbackDismissed],
  },
  {
    description:
      "Replay committed Feedback events into the replaceable feedback inbox index.",
  }
) {}

export const FeedbackIndexLive = FeedbackIndex.toLayer(
  Effect.gen(function* feedbackIndexHandler() {
    const store = yield* CatalogStore;

    return Effect.fn("FeedbackIndex.record")(function* record(batch) {
      for (const { key, event, envelope } of batch) {
        const row = {
          feedback: key.id,
          stream: envelope.stream,
          seq: envelope.seq,
          recordedAt: envelope.at,
          event,
        };

        yield* store.recordFeedback([row]).pipe(
          Effect.catchTag("InvalidCatalogInput", (failure) =>
            store.quarantine(row, String(failure.cause).slice(0, 2048))
          ),
          Effect.orDie
        );
      }
    });
  }),
  { batch: { size: 25 } }
);
