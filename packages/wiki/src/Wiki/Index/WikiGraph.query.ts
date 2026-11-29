import * as Domain from "@alchemy.run/domain";
import { LoreGraphSnapshotSchema } from "@rat-stack/lore";
import { Effect, Schema } from "effect";

import { PageOrRevisionNotFound } from "../Rejections.rejection.ts";
import { Revision, WikiId } from "../WikiValues.ts";
import { WikiIndex } from "./WikiIndex.projection.ts";
import { WikiIndexStore } from "./WikiIndexStore.ts";

const siteInput = { site: WikiId };

const rejects = [PageOrRevisionNotFound] as const;

export class WikiGraph extends Domain.Query(
  "WikiGraph",
  {
    input: siteInput,
    success: Schema.Struct({
      revision: Revision,
      graph: LoreGraphSnapshotSchema,
    }),
    waitsFor: [WikiIndex],
    rejects,
  },
  { description: "Read the current public LoreGraph snapshot." }
) {}

export const WikiGraphLive = WikiGraph.toLayer(
  Effect.gen(function* wikiGraphHandler() {
    const index = yield* WikiIndexStore;

    return Effect.fn("WikiGraph.get")(function* readGraph({ site }) {
      const found = yield* index.get(site);

      if (found === undefined) {
        return yield* new PageOrRevisionNotFound({ kind: "site", value: site });
      }

      return { revision: found.head.revision, graph: found.graph };
    });
  })
);
