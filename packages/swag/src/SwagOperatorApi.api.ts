import * as Domain from "@alchemy.run/domain";

import { Swag } from "./Swag.model.ts";

export class SwagOperatorApi extends Domain.Api(
  "SwagOperatorApi",
  {
    model: Swag,
    commands: [
      "SetCount",
      "SetShipTo",
      "Approve",
      "Decline",
      "MarkShipped",
      "ReleaseUnit",
      "RecordContactRead",
    ],
    views: [],
    streams: [],
    queries: ["SwagQueue", "SwagContact"],
  },
  {
    description:
      "The desk's access: counts, countries, decisions, shipping, and one sealed contact at a time.",
  }
) {}
