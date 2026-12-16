import { implement } from "@rat-stack/capability/implement";
import {
  ResourceNotFound,
  siteNeighborsContract,
} from "@rat-stack/core/contracts";
import { siteNeighborhood } from "@rat-stack/core/site-graph";
import { Effect } from "effect";

import { ContentStore } from "../content-store.js";

export const siteNeighbors = implement(
  siteNeighborsContract,
  Effect.fnUntraced(function* readNeighbors(query) {
    const store = yield* ContentStore;
    const index = yield* store.readSiteIndex;
    const result = siteNeighborhood(index, query);

    if (result === undefined) {
      return yield* new ResourceNotFound({
        id: query.nodeId,
        message:
          "Unknown site node. Only public nodes are available. Fix: use a route or node ID from `/graph.md`.",
      });
    }

    return result;
  })
);
