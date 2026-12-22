import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { CardRecord } from "./values.ts";

export class Unauthorized extends Domain.Rejection(
  "Unauthorized",
  {
    action: Schema.NonEmptyString,
    reason: Schema.Literals([
      "unauthenticated",
      "principal",
      "scope",
      "undo-window-open",
    ]),
    record: Schema.NullOr(CardRecord),
  },
  {
    httpApiStatus: 403,
    description:
      "This caller may not do that. The reason says whether the caller, the card's owner or the open undo window is the problem. The record is null when the caller may not see the card.",
  }
) {}
