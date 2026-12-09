import * as Domain from "@alchemy.run/domain";

export class RequestNotFound extends Domain.Rejection(
  "RequestNotFound",
  {},
  {
    httpApiStatus: 404,
    description:
      "No request matches that id and secret in a state this command accepts. A wrong id and a wrong secret look the same.",
  }
) {}
