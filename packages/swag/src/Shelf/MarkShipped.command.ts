import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { OperatorToken } from "../Operator.middleware.ts";
import { RequestNotFound } from "./RequestNotFound.rejection.ts";
import { ShelfId } from "./Shelf.id.ts";
import { RequestId, Sku } from "./SwagValues.ts";

export class RequestShipped extends Domain.Event("RequestShipped", {
  requestId: RequestId,
  sku: Sku,
  purgeAt: Schema.Finite,
}) {}

export class NotApproved extends Domain.Rejection(
  "NotApproved",
  { requestId: RequestId },
  {
    httpApiStatus: 409,
    description: "Approve the request before marking it shipped.",
  }
) {}

export class MarkShipped extends Domain.Command(
  "MarkShipped",
  {
    target: ShelfId,
    middleware: [OperatorToken],
    input: { requestId: RequestId },
    events: [RequestShipped],
    rejects: [RequestNotFound, NotApproved],
  },
  {
    description:
      "Record that an approved request's parcel left, including a cancelled one whose parcel was already handed over.",
  }
) {}
