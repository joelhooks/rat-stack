import * as Domain from "@alchemy.run/domain";
import * as Layer from "effect/Layer";

import { VendorChanges, VendorChangesLive } from "./vendor-changes.query.ts";
import { VendorSurface } from "./vendor-surface.aggregate.ts";
import {
  VendorWatchIndex,
  VendorWatchIndexLive,
} from "./vendor-watch-index.projection.ts";

export class VendorWatch extends Domain.Model(
  "VendorWatch",
  {
    aggregates: [VendorSurface],
    views: [],
    projections: [VendorWatchIndex],
    queries: [VendorChanges],
  },
  {
    description:
      "Event-sourced vendor API, MCP, and documentation surface change detection.",
  }
) {}

export const VendorWatchHandlers = Layer.mergeAll(
  VendorWatchIndexLive,
  VendorChangesLive
);
