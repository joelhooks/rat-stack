import * as Domain from "@alchemy.run/domain";
import * as Layer from "effect/Layer";

import {
  ContactRetention,
  ContactRetentionLive,
} from "./Contact/ContactRetention.projection.ts";
import { SwagContact, SwagContactLive } from "./Contact/SwagContact.query.ts";
import {
  SwagEvidence,
  SwagEvidenceLive,
} from "./Contact/SwagEvidence.query.ts";
import { Shelf } from "./Shelf/Shelf.aggregate.ts";
import { SwagAdoption, SwagAdoptionLive } from "./Shelf/SwagAdoption.query.ts";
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
import {
  SwagWallEntries,
  SwagWallEntriesLive,
} from "./Wall/SwagWallEntries.query.ts";
import {
  WallRetention,
  WallRetentionLive,
} from "./Wall/WallRetention.projection.ts";

export class Swag extends Domain.Model(
  "Swag",
  {
    aggregates: [Shelf],
    views: [],
    policies: [SwagDeadlines],
    projections: [ContactRetention, WallRetention],
    queries: [
      SwagStock,
      SwagRequestStatus,
      SwagQueue,
      SwagContact,
      SwagEvidence,
      SwagAdoption,
      SwagWallEntries,
    ],
  },
  {
    description:
      "Finite swag stock and agent requests for it, qualified by receipts and a confessed sin or killed mutant; no address, email or evidence text ever enters the model.",
  }
) {}

export const SwagHandlers = Layer.mergeAll(
  SwagDeadlinesLive,
  ContactRetentionLive,
  SwagStockLive,
  SwagRequestStatusLive,
  SwagQueueLive,
  SwagContactLive,
  SwagEvidenceLive,
  SwagAdoptionLive,
  WallRetentionLive,
  SwagWallEntriesLive
);
