import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";

import { ChaosDrill } from "./chaos-drill.aggregate.ts";
import { DrillAlarmAcknowledged } from "./drill-alarm-acknowledged.event.ts";
import { DrillResultRecorded } from "./drill-result-recorded.event.ts";
import { StandardsStore } from "./standards-store.ts";

export class ChaosDrillIndex extends Domain.Projection(
  "ChaosDrillIndex",
  {
    from: [ChaosDrill],
    key: ChaosDrill,
    on: [DrillResultRecorded, DrillAlarmAcknowledged],
  },
  {
    description:
      "Replay committed ChaosDrill events into the replaceable chaos health read index.",
  }
) {}

export const ChaosDrillIndexLive = ChaosDrillIndex.toLayer(
  Effect.gen(function* chaosDrillIndexHandler() {
    const store = yield* StandardsStore;

    return Effect.fn("ChaosDrillIndex.record")(function* record(batch) {
      for (const { key, event, envelope } of batch) {
        const row = {
          drillId: key.id,
          stream: envelope.stream,
          seq: envelope.seq,
          recordedAt: envelope.at,
          event,
        };

        yield* store.recordDrillEvents([row]).pipe(
          Effect.catchTag("InvalidStandardsInput", (failure) =>
            store.quarantineDrillEvent(
              row,
              String(failure.cause).slice(0, 2048)
            )
          ),
          Effect.orDie
        );
      }
    });
  }),
  { batch: { size: 25 } }
);
