import { implement } from "@rat-stack/capability/implement";
import { neighborhood } from "@rat-stack/core/community-graph";
import {
  communityNeighborsContract,
  ResourceNotFound,
} from "@rat-stack/core/contracts";
import { Effect } from "effect";

import { ContentStore } from "../content-store.js";

export const communityNeighbors = implement(
  communityNeighborsContract,
  (query) =>
    ContentStore.use((store) => store.community).pipe(
      Effect.flatMap((graph) => {
        const result = neighborhood(graph, query);

        return result === undefined
          ? Effect.fail(
              new ResourceNotFound({
                id: query.nodeId,
                message:
                  "Unknown community node. Only public records are available. Fix: use `profile:<id>` from `listPeople`.",
              })
            )
          : Effect.succeed(result);
      })
    )
);
