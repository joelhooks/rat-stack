import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class InvalidVendorWatchInput extends Domain.Rejection(
  "InvalidVendorWatchInput",
  {
    cause: Schema.Unknown,
  },
  {
    description:
      "A vendor-watch index row failed schema or identity validation.",
  }
) {}
