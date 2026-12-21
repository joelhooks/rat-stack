import * as Domain from "@alchemy.run/domain";

export class Unauthorized extends Domain.Rejection(
  "Unauthorized",
  {},
  {
    httpApiStatus: 401,
    description: "Supply the standards operator bearer token.",
  }
) {}
