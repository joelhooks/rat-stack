import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { SwagWallStore } from "./SwagWallStore.ts";
import type { StoredWallRow } from "./SwagWallStore.ts";

export const swagWallMemory = (rows: Map<string, StoredWallRow>) =>
  Layer.succeed(SwagWallStore, {
    put: Effect.fn("SwagWallStore.put")(
      (...[row]: Parameters<SwagWallStore["Service"]["put"]>) =>
        Effect.sync(() => {
          rows.set(row.requestId, row);
        })
    ),
    remove: Effect.fn("SwagWallStore.remove")(
      (...[requestIds]: Parameters<SwagWallStore["Service"]["remove"]>) =>
        Effect.sync(() => {
          for (const requestId of requestIds) {
            rows.delete(requestId);
          }
        })
    ),
    list: Effect.fn("SwagWallStore.list")(() =>
      Effect.sync(() => [...rows.values()])
    ),
  });
