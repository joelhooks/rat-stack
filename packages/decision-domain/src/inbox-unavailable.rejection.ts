import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class InboxUnavailable extends Domain.Rejection(
  "InboxUnavailable",
  {
    operation: Schema.NonEmptyString,
    cause: Schema.Unknown,
  },
  {
    description:
      "The replaceable inbox index is temporarily unavailable. The cards are safe; retry the read.",
  }
) {}
