import * as Domain from "@alchemy.run/domain";

export class NoActiveDrillAlarm extends Domain.Rejection(
  "NoActiveDrillAlarm",
  {},
  {
    description: "No active chaos-drill RTO alarm exists to acknowledge.",
  }
) {}
