import * as Domain from "@alchemy.run/domain";

import { CardRecord } from "./values.ts";

export class SpecificsChanged extends Domain.Rejection(
  "SpecificsChanged",
  {
    record: CardRecord,
  },
  {
    httpApiStatus: 409,
    description:
      "The guard text is not the text the person saw. Show the record's guard and ask again.",
  }
) {}
