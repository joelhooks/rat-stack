import * as Domain from "@alchemy.run/domain";

import { Wake } from "./wake-schedule.ts";

export class WakeDelivery extends Domain.ExternalSystem(
  "WakeDelivery",
  { wake: { args: Wake.fields } },
  {
    description:
      "Wakes Switchboard once an answer is final. Delivery can repeat, so the receiver drops a wakeId it has seen.",
  }
) {}
