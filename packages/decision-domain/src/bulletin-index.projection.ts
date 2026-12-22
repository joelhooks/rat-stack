import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";

import { BulletinAcknowledged } from "./bulletin-acknowledged.event.ts";
import { BulletinPosted } from "./bulletin-posted.event.ts";
import { Bulletin } from "./bulletin.aggregate.ts";
import { InboxStore } from "./inbox-store.ts";

export class BulletinIndex extends Domain.Projection(
  "BulletinIndex",
  {
    from: [Bulletin],
    key: Bulletin,
    on: [BulletinAcknowledged, BulletinPosted],
  },
  {
    description:
      "Replay each bulletin's events into the replaceable inbox index.",
  }
) {}

export const BulletinIndexLive = BulletinIndex.toLayer(
  Effect.gen(function* bulletinIndexHandler() {
    const store = yield* InboxStore;

    return Effect.fn("BulletinIndex.record")(function* record(batch) {
      for (const { key, event, envelope } of batch) {
        const row = {
          id: key.id,
          stream: envelope.stream,
          seq: envelope.seq,
          event,
        };

        yield* store.recordBulletins([row]).pipe(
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
