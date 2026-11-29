import * as Domain from "@alchemy.run/domain";
import { Effect } from "effect";

import { WikiRevisionPublished } from "../batch.ts";
import { Wiki } from "../Wiki.aggregate.ts";
import { WikiIndexStore } from "./WikiIndexStore.ts";

export class WikiIndex extends Domain.Projection(
  "WikiIndex",
  {
    from: [Wiki],
    key: Wiki,
    on: [WikiRevisionPublished],
  },
  {
    description:
      "Rebuild the public index from published wiki revision deltas.",
  }
) {}

export const WikiIndexLive = WikiIndex.toLayer(
  Effect.gen(function* wikiIndexHandler() {
    const index = yield* WikiIndexStore;

    return Effect.fn("WikiIndex.record")(function* record(batch) {
      for (const { key, event, envelope } of batch) {
        yield* event.delta.revision === envelope.seq
          ? index.record(key.id, event.delta)
          : Effect.die(
              new Error("Wiki events must match their stream revision.")
            );
      }
    });
  }),
  { batch: { size: 25 } }
);
