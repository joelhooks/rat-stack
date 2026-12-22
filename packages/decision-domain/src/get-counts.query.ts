import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";

import { authorizeRead } from "./authority.ts";
import { RequireDecisionActor } from "./decision-actor.middleware.ts";
import { InboxIndex } from "./inbox-index.projection.ts";
import { InboxStore } from "./inbox-store.ts";
import { InboxUnavailable } from "./inbox-unavailable.rejection.ts";
import { InvalidInboxInput } from "./invalid-inbox-input.rejection.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import { InboxCounts } from "./values.ts";

export class GetCounts extends Domain.Query(
  "GetCounts",
  {
    success: InboxCounts,
    waitsFor: [InboxIndex],
    middleware: [RequireDecisionActor],
    rejects: [InboxUnavailable, InvalidInboxInput, Unauthorized],
  },
  {
    description:
      "Count the open cards in each bucket. The urgent count is the badge, and nothing but an open urgent card raises it.",
  }
) {}

export const GetCountsLive = GetCounts.toLayer(
  Effect.gen(function* getCountsHandler() {
    const store = yield* InboxStore;

    return Effect.fn("GetCounts.handle")(function* handle() {
      yield* authorizeRead("GetCounts");

      return yield* store.counts;
    });
  })
);
