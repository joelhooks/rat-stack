import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class InvalidInboxInput extends Domain.Rejection(
  "InvalidInboxInput",
  {
    cause: Schema.Unknown,
  },
  {
    description: "An inbox index row or cursor failed validation.",
  }
) {}
