import * as Domain from "@alchemy.run/domain";

import { CardRecord } from "./values.ts";

export class GuardRequired extends Domain.Rejection(
  "GuardRequired",
  {
    record: CardRecord,
  },
  {
    httpApiStatus: 409,
    description:
      "This card is guarded. Send guardSeen with the specificsHash of the text the person saw.",
  }
) {}
