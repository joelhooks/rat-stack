import * as Domain from "@alchemy.run/domain";

import { Swag } from "./Swag.model.ts";

export class SwagIntakeApi extends Domain.Api(
  "SwagIntakeApi",
  {
    model: Swag,
    commands: ["SubmitRequest", "WithdrawRequest"],
    views: [],
    streams: [],
    queries: ["SwagStock", "SwagRequestStatus"],
  },
  {
    description:
      "The site's access: queue a request, withdraw one by its secret, and read stock and status. Never an address.",
  }
) {}
