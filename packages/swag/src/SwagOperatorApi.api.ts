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
      "RateSin",
      "PublishConfession",
      "UnpublishConfession",
    ],
    views: [],
    streams: [],
    queries: ["SwagQueue", "SwagContact", "SwagEvidence", "SwagAdoption"],
  },
  {
    description:
      "The desk's access: counts, countries, decisions, ratings, the wall, shipping, adoption counts, and one sealed contact or evidence envelope at a time.",
  }
) {}
