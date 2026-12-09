import * as Domain from "@alchemy.run/domain";

import { OperatorToken } from "../Operator.middleware.ts";
import { OutOfStock } from "./OutOfStock.rejection.ts";
import { RequestNotFound } from "./RequestNotFound.rejection.ts";
import { ShelfId } from "./Shelf.id.ts";
import { RequestId, Sku } from "./SwagValues.ts";

export class RequestApproved extends Domain.Event("RequestApproved", {
  requestId: RequestId,
  sku: Sku,
}) {}

export class Approve extends Domain.Command(
  "Approve",
  {
    target: ShelfId,
    middleware: [OperatorToken],
    input: { requestId: RequestId },
    events: [RequestApproved],
    rejects: [RequestNotFound, OutOfStock],
  },
  { description: "Approve a pending request; one unit of its size is spent." }
) {}
