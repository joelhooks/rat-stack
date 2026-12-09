import * as Domain from "@alchemy.run/domain";

import { OperatorToken } from "../Operator.middleware.ts";
import { RequestNotFound } from "./RequestNotFound.rejection.ts";
import { ShelfId } from "./Shelf.id.ts";
import { RequestId } from "./SwagValues.ts";

export class ContactRead extends Domain.Event("ContactRead", {
  requestId: RequestId,
}) {}

export class RecordContactRead extends Domain.Command(
  "RecordContactRead",
  {
    target: ShelfId,
    middleware: [OperatorToken],
    input: { requestId: RequestId },
    events: [ContactRead],
    rejects: [RequestNotFound],
  },
  {
    description:
      "Record that an operator is about to open a request's sealed contact: the id and the time only.",
  }
) {}
