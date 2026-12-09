import * as Domain from "@alchemy.run/domain";

import { OperatorToken } from "../Operator.middleware.ts";
import { RequestNotFound } from "./RequestNotFound.rejection.ts";
import { ShelfId } from "./Shelf.id.ts";
import { RequestId, Sku } from "./SwagValues.ts";

export class UnitReleased extends Domain.Event("UnitReleased", {
  requestId: RequestId,
  sku: Sku,
}) {}

export class ReleaseUnit extends Domain.Command(
  "ReleaseUnit",
  {
    target: ShelfId,
    middleware: [OperatorToken],
    input: { requestId: RequestId },
    events: [UnitReleased],
    rejects: [RequestNotFound],
  },
  {
    description:
      "Return a cancelled request's unit to the shelf once you have confirmed its parcel did not leave.",
  }
) {}
