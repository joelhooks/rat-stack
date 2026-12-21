import * as Domain from "@alchemy.run/domain";

import { Standards } from "./standards.model.ts";

export class OperatorApi extends Domain.Api(
  "StandardsOperatorApi",
  {
    model: Standards,
    commands: [
      "RecordObservation",
      "AcknowledgeDrift",
      "CharterMigration",
      "ResolveDrift",
      "RecordDrillResult",
      "AcknowledgeDrillAlarm",
    ],
    views: [],
    streams: [],
    queries: ["FleetDrift", "ChaosHealth"],
  },
  {
    description:
      "Authenticated operator access to repository standards observations and chaos drill health.",
  }
) {}
