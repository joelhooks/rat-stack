import * as Domain from "@alchemy.run/domain";
import * as Layer from "effect/Layer";

import {
  ChaosDrillIndex,
  ChaosDrillIndexLive,
} from "./chaos-drill-index.projection.ts";
import { ChaosDrill } from "./chaos-drill.aggregate.ts";
import { ChaosHealth, ChaosHealthLive } from "./chaos-health.query.ts";
import { FleetDrift, FleetDriftLive } from "./fleet-drift.query.ts";
import { RepoStandard } from "./repo-standard.aggregate.ts";
import {
  StandardsIndex,
  StandardsIndexLive,
} from "./standards-index.projection.ts";

export class Standards extends Domain.Model(
  "Standards",
  {
    aggregates: [RepoStandard, ChaosDrill],
    views: [],
    projections: [StandardsIndex, ChaosDrillIndex],
    queries: [FleetDrift, ChaosHealth],
  },
  {
    description:
      "Authoritative fleet standards drift ledger and chaos recovery-time drill model.",
  }
) {}

export const StandardsHandlers = Layer.mergeAll(
  StandardsIndexLive,
  ChaosDrillIndexLive,
  FleetDriftLive,
  ChaosHealthLive
);
