import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";

import { ChangeDecided } from "./change-decided.event.ts";
import { SurfaceChanged } from "./surface-changed.event.ts";
import { VendorSurface } from "./vendor-surface.aggregate.ts";
import { VendorWatchStore } from "./vendor-watch-store.ts";

export class VendorWatchIndex extends Domain.Projection(
  "VendorWatchIndex",
  {
    from: [VendorSurface],
    key: VendorSurface,
    on: [SurfaceChanged, ChangeDecided],
  },
  {
    description:
      "Replay committed VendorSurface events into the replaceable vendor-watch index.",
  }
) {}

export const VendorWatchIndexLive = VendorWatchIndex.toLayer(
  Effect.gen(function* vendorWatchIndexHandler() {
    const store = yield* VendorWatchStore;

    return Effect.fn("VendorWatchIndex.record")(function* record(batch) {
      for (const { key, event, envelope } of batch) {
        const row = {
          surfaceId: key.id,
          stream: envelope.stream,
          seq: envelope.seq,
          recordedAt: envelope.at,
          event,
        };

        yield* store.record([row]).pipe(
          Effect.catchTag("InvalidVendorWatchInput", (failure) =>
            store.quarantine(row, String(failure.cause).slice(0, 2048))
          ),
          Effect.orDie
        );
      }
    });
  }),
  { batch: { size: 25 } }
);
