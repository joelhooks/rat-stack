import * as Domain from "@alchemy.run/domain";
import * as Layer from "effect/Layer";

import {
  ContactRetention,
  ContactRetentionLive,
} from "./Contact/ContactRetention.projection.ts";
import { SwagContact, SwagContactLive } from "./Contact/SwagContact.query.ts";
import { Shelf } from "./Shelf/Shelf.aggregate.ts";
import {
  SwagDeadlines,
  SwagDeadlinesLive,
} from "./Shelf/SwagDeadlines.policy.ts";
import { SwagQueue, SwagQueueLive } from "./Shelf/SwagQueue.query.ts";
import {
  SwagRequestStatus,
  SwagRequestStatusLive,
} from "./Shelf/SwagRequestStatus.query.ts";
import { SwagStock, SwagStockLive } from "./Shelf/SwagStock.query.ts";

export class Swag extends Domain.Model(
  "Swag",
  {
    aggregates: [Shelf],
    views: [],
    policies: [SwagDeadlines],
    projections: [ContactRetention],
    queries: [SwagStock, SwagRequestStatus, SwagQueue, SwagContact],
  },
  {
    description:
      "Finite swag stock and agent requests for it; no address or email ever enters the model.",
  }
) {}

export const SwagHandlers = Layer.mergeAll(
  SwagDeadlinesLive,
  ContactRetentionLive,
  SwagStockLive,
  SwagRequestStatusLive,
  SwagQueueLive,
  SwagContactLive
);
