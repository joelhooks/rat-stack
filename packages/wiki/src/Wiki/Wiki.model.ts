import * as Domain from "@alchemy.run/domain";
import { Layer } from "effect";

import {
  WikiBacklinks,
  WikiBacklinksLive,
  WikiGraph,
  WikiGraphLive,
  WikiPage,
  WikiPageLive,
} from "./Index/read-wiki.ts";
import { WikiIndex, WikiIndexLive } from "./Index/WikiIndex.projection.ts";
import { Wiki } from "./Wiki.aggregate.ts";
import { WikiHistory, WikiHistoryLive } from "./WikiHistory.view.ts";

export class WikiModel extends Domain.Model(
  "Wiki",
  {
    aggregates: [Wiki],
    views: [WikiHistory],
    projections: [WikiIndex],
    queries: [WikiPage, WikiBacklinks, WikiGraph],
  },
  {
    description:
      "An in-memory cartridge for an atomically validated, revisioned public wiki.",
  }
) {}

export const WikiHandlers = Layer.mergeAll(
  WikiHistoryLive,
  WikiIndexLive,
  WikiPageLive,
  WikiBacklinksLive,
  WikiGraphLive
);
