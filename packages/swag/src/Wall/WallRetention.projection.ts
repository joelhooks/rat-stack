import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";

import { ContactForgotten } from "../Shelf/ContactForgotten.event.ts";
import { RequestDeclined } from "../Shelf/Decline.command.ts";
import { WallHidden } from "../Shelf/HideFromWall.command.ts";
import { Shelf } from "../Shelf/Shelf.aggregate.ts";
import { SHELF } from "../Shelf/Shelf.id.ts";
import { ConfessionUnpublished } from "../Shelf/UnpublishConfession.command.ts";
import {
  RequestCancelled,
  RequestWithdrawn,
} from "../Shelf/WithdrawRequest.command.ts";
import { SwagWallStore } from "./SwagWallStore.ts";

export class WallRetention extends Domain.Projection(
  "WallRetention",
  {
    from: [Shelf],
    key: Shelf,
    on: [
      ConfessionUnpublished,
      WallHidden,
      RequestDeclined,
      RequestWithdrawn,
      RequestCancelled,
      ContactForgotten,
    ],
  },
  {
    description:
      "Delete a wall row once its entry is taken down, hidden or withdrawn, unless the Shelf shows it published again since. The synchronous delete in the same call comes first; this catches any row a retry wrote back.",
  }
) {}

export const WallRetentionLive = WallRetention.toLayer(
  Effect.gen(function* wallRetentionHandler() {
    const wall = yield* SwagWallStore;
    const shelves = yield* Shelf;

    return Effect.fn("WallRetention.remove")(function* remove(batch) {
      const { requests } = yield* shelves.get(SHELF);

      yield* wall.remove(
        batch
          .map(({ event }) => event.requestId)
          .filter((requestId) => requests[requestId]?.published === undefined)
      );
    });
  }),
  { batch: { size: 50 } }
);
