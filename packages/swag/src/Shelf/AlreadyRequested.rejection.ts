import * as Domain from "@alchemy.run/domain";

export class AlreadyRequested extends Domain.Rejection(
  "AlreadyRequested",
  {},
  {
    httpApiStatus: 409,
    description:
      "This person already holds their share of this drop: one hat and one shirt each, counting pending, approved and shipped requests. A legacy `SubmitRequest` allows one open request at a time.",
  }
) {}
