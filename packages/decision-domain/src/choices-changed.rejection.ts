import * as Domain from "@alchemy.run/domain";

import { CardRecord } from "./values.ts";

export class ChoicesChanged extends Domain.Rejection(
  "ChoicesChanged",
  {
    record: CardRecord,
  },
  {
    httpApiStatus: 409,
    description:
      "The title, choices, rows or guard changed after the person looked. Show the record and ask again.",
  }
) {}
