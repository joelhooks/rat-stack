import * as Domain from "@alchemy.run/domain";

import { VendorWatch } from "./vendor-watch.model.ts";

export class OperatorApi extends Domain.Api(
  "VendorWatchOperatorApi",
  {
    model: VendorWatch,
    commands: ["RecordSnapshot", "DecideChange"],
    views: [],
    streams: [],
    queries: ["VendorChanges"],
  },
  {
    description:
      "Authenticated operator access to vendor surface change diffs and triage decisions.",
  }
) {}
