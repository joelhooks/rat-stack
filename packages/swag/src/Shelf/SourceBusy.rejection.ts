import * as Domain from "@alchemy.run/domain";

export class SourceBusy extends Domain.Rejection(
  "SourceBusy",
  {},
  {
    httpApiStatus: 429,
    description: "This source made its requests for the day.",
  }
) {}
