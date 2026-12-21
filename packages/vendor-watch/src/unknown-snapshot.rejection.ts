import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class UnknownSnapshot extends Domain.Rejection(
  "UnknownSnapshot",
  {
    requestedSha256: Schema.NonEmptyString,
  },
  {
    description: "No recorded surface snapshot matches the requested digest.",
  }
) {}
