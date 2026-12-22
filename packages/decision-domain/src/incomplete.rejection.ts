import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { CardRecord } from "./values.ts";

export class Incomplete extends Domain.Rejection(
  "Incomplete",
  {
    missing: Schema.NonEmptyArray(Schema.NonEmptyString),
    record: Schema.NullOr(CardRecord),
  },
  {
    httpApiStatus: 409,
    description:
      "The request leaves something out or names something the card does not offer. Fix each entry in missing and send again.",
  }
) {}
