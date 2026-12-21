import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";

import { DriftAcknowledged } from "./drift-acknowledged.event.ts";
import { DriftResolved } from "./drift-resolved.event.ts";
import { MigrationChartered } from "./migration-chartered.event.ts";
import { ObservationRecorded } from "./observation-recorded.event.ts";
import { RepoStandard } from "./repo-standard.aggregate.ts";
import { StandardsStore } from "./standards-store.ts";

export class StandardsIndex extends Domain.Projection(
  "StandardsIndex",
  {
    from: [RepoStandard],
    key: RepoStandard,
    on: [
      ObservationRecorded,
      DriftAcknowledged,
      MigrationChartered,
      DriftResolved,
    ],
  },
  {
    description:
      "Replay committed RepoStandard events into the replaceable standards read index.",
  }
) {}

export const StandardsIndexLive = StandardsIndex.toLayer(
  Effect.gen(function* standardsIndexHandler() {
    const store = yield* StandardsStore;

    return Effect.fn("StandardsIndex.record")(function* record(batch) {
      for (const { key, event, envelope } of batch) {
        const row = {
          repo: key.id,
          stream: envelope.stream,
          seq: envelope.seq,
          recordedAt: envelope.at,
          event,
        };

        yield* store.recordRepoEvents([row]).pipe(
          Effect.catchTag("InvalidStandardsInput", (failure) =>
            store.quarantineRepoEvent(row, String(failure.cause).slice(0, 2048))
          ),
          Effect.orDie
        );
      }
    });
  }),
  { batch: { size: 25 } }
);
