import * as Domain from "@alchemy.run/domain";
import { ChaosDrillIndex } from "@rat-stack/standards/chaos-drill-index.projection";
import { ChaosDrill } from "@rat-stack/standards/chaos-drill.aggregate";
import { ChaosHealth } from "@rat-stack/standards/chaos-health.query";
import { FleetDrift } from "@rat-stack/standards/fleet-drift.query";
import { RepoStandard } from "@rat-stack/standards/repo-standard.aggregate";
import { StandardsIndex } from "@rat-stack/standards/standards-index.projection";
import { StandardsHandlers } from "@rat-stack/standards/standards.model";
import { VendorChanges } from "@rat-stack/vendor-watch/vendor-changes.query";
import { VendorSurface } from "@rat-stack/vendor-watch/vendor-surface.aggregate";
import { VendorWatchIndex } from "@rat-stack/vendor-watch/vendor-watch-index.projection";
import { VendorWatchHandlers } from "@rat-stack/vendor-watch/vendor-watch.model";
import * as Layer from "effect/Layer";

export class Steward extends Domain.Model(
  "Steward",
  {
    aggregates: [RepoStandard, ChaosDrill, VendorSurface],
    views: [],
    projections: [StandardsIndex, ChaosDrillIndex, VendorWatchIndex],
    queries: [FleetDrift, ChaosHealth, VendorChanges],
  },
  {
    description:
      "Unified portable Steward host composing @rat-stack/standards and @rat-stack/vendor-watch.",
  }
) {}

export const StewardHandlers = Layer.mergeAll(
  StandardsHandlers,
  VendorWatchHandlers
);
