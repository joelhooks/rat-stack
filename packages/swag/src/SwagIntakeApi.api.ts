import * as Domain from "@alchemy.run/domain";

import { Swag } from "./Swag.model.ts";

export class SwagIntakeApi extends Domain.Api(
  "SwagIntakeApi",
  {
    model: Swag,
    commands: [
      "SubmitRequest",
      "SubmitQualifiedRequest",
      "WithdrawRequest",
      "HideFromWall",
    ],
    views: [],
    streams: [],
    queries: ["SwagStock", "SwagRequestStatus", "SwagWallEntries"],
  },
  {
    description:
      "The site's access: queue a request, withdraw or hide one by its secret, and read stock, status and the published wall. Never an address or evidence text.",
  }
) {}
