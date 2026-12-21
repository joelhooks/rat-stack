import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class InvalidStandardsInput extends Domain.Rejection(
  "InvalidStandardsInput",
  {
    cause: Schema.Unknown,
  },
  {
    description: "A standards index row failed schema or identity validation.",
  }
) {}
