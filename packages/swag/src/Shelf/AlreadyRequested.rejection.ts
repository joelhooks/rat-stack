import * as Domain from "@alchemy.run/domain";

export class AlreadyRequested extends Domain.Rejection(
  "AlreadyRequested",
  {},
  {
    httpApiStatus: 409,
    description: "This person already has a pending or approved request.",
  }
) {}
