import * as Domain from "@alchemy.run/domain";

export class UnobservedRepo extends Domain.Rejection(
  "UnobservedRepo",
  {},
  {
    description: "Record at least one observation before deciding drift.",
  }
) {}
