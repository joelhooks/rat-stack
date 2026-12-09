import * as Domain from "@alchemy.run/domain";

import { OperatorToken } from "../Operator.middleware.ts";
import { RequestNotFound } from "./RequestNotFound.rejection.ts";
import { ShelfId } from "./Shelf.id.ts";
import { DeclineReason, ReleasedFrom, RequestId, Sku } from "./SwagValues.ts";

export class RequestDeclined extends Domain.Event("RequestDeclined", {
  requestId: RequestId,
  sku: Sku,
  from: ReleasedFrom,
  reason: DeclineReason,
}) {}

export class Decline extends Domain.Command(
  "Decline",
  {
    target: ShelfId,
    middleware: [OperatorToken],
    input: { requestId: RequestId, reason: DeclineReason },
    events: [RequestDeclined],
    rejects: [RequestNotFound],
  },
  {
    description:
      "Decline a pending or approved request with a reason; an approved unit goes back and the address is deleted.",
  }
) {}
