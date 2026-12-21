import * as Domain from "@alchemy.run/domain";

import { Steward } from "./steward.model.ts";

export class StewardApi extends Domain.Api(
  "StewardApi",
  {
    model: Steward,
    commands: [
      "RecordObservation",
      "AcknowledgeDrift",
      "CharterMigration",
      "ResolveDrift",
      "RecordDrillResult",
      "AcknowledgeDrillAlarm",
      "RecordSnapshot",
      "DecideChange",
    ],
    views: [],
    streams: [],
    queries: ["FleetDrift", "ChaosHealth", "VendorChanges"],
  },
  {
    description:
      "Authenticated operator API for standards drift, chaos RTO drills, and vendor surface watch.",
  }
) {}
