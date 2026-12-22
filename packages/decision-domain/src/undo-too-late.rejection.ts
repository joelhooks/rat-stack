import * as Domain from "@alchemy.run/domain";

import { CardRecord } from "./values.ts";

export class UndoTooLate extends Domain.Rejection(
  "UndoTooLate",
  {
    record: CardRecord,
  },
  {
    httpApiStatus: 409,
    description:
      "The undo window has closed and the work may have started. Ask Switchboard to change course.",
  }
) {}
