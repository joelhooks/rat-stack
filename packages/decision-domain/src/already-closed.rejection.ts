import * as Domain from "@alchemy.run/domain";

import { CardRecord } from "./values.ts";

export class AlreadyClosed extends Domain.Rejection(
  "AlreadyClosed",
  {
    record: CardRecord,
  },
  {
    httpApiStatus: 409,
    description:
      "The question is no longer open: it was answered, or Switchboard closed it. The record says which.",
  }
) {}
