import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class StandardsUnavailable extends Domain.Rejection(
  "StandardsUnavailable",
  {
    operation: Schema.NonEmptyString,
    cause: Schema.Unknown,
  },
  {
    description:
      "The replaceable standards index store is temporarily unavailable.",
  }
) {}
