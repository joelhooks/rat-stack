import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { CardRecord } from "./values.ts";

export class NotFound extends Domain.Rejection(
  "NotFound",
  {
    id: Schema.NonEmptyString,
    record: Schema.NullOr(CardRecord),
  },
  {
    httpApiStatus: 404,
    description:
      "Nothing under that id is available to this caller. A person never sees a card that is still a proposal.",
  }
) {}
