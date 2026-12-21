import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class VendorWatchUnavailable extends Domain.Rejection(
  "VendorWatchUnavailable",
  {
    operation: Schema.NonEmptyString,
    cause: Schema.Unknown,
  },
  {
    description:
      "The replaceable vendor-watch index store is temporarily unavailable.",
  }
) {}
