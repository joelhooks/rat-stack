import * as Domain from "@alchemy.run/domain";

import { CardRecord } from "./values.ts";

export class SideChatTaken extends Domain.Rejection(
  "SideChatTaken",
  {
    record: CardRecord,
  },
  {
    httpApiStatus: 409,
    description:
      "This card belongs to another chat. Open the chat named on the card.",
  }
) {}
