import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { Operator } from "../Operator.context.ts";
import { OperatorToken } from "../Operator.middleware.ts";
import { Unauthorized } from "../Unauthorized.rejection.ts";
import { Shelf } from "./Shelf.aggregate.ts";
import { SHELF } from "./Shelf.id.ts";
import { approvedOf, countOf, shippedOf } from "./ShelfState.ts";
import { StockReport, stockOf } from "./SwagStock.query.ts";
import {
  Country,
  RequestId,
  RequestStatus,
  Sku,
  SWAG_SKUS,
} from "./SwagValues.ts";

export const QueueEntry = Schema.Struct({
  requestId: RequestId,
  sku: Sku,
  country: Country,
  status: RequestStatus,
  receivedAt: Schema.Finite,
  expiresAt: Schema.Finite,
  unitHeld: Schema.Boolean,
  contactKept: Schema.Boolean,
  duplicateAddressHint: Schema.Boolean,
});

export const QueueReport = Schema.Struct({
  ...StockReport.fields,
  counts: Schema.Array(
    Schema.Struct({
      sku: Sku,
      count: Schema.Int,
      approved: Schema.Int,
      shipped: Schema.Int,
    })
  ),
  requests: Schema.Array(QueueEntry),
});

export class SwagQueue extends Domain.Query(
  "SwagQueue",
  {
    input: { statuses: Schema.Array(RequestStatus) },
    success: QueueReport,
    middleware: [OperatorToken],
    rejects: [Unauthorized],
  },
  {
    description:
      "The requests in the given statuses, oldest first, with counts and stock. Shows the country only, never an address.",
  }
) {}

export const SwagQueueLive = SwagQueue.toLayer(
  Effect.gen(function* swagQueueHandler() {
    const shelves = yield* Shelf;

    return Effect.fn("SwagQueue.handle")(function* handle(input) {
      if (Option.isNone(yield* Effect.serviceOption(Operator))) {
        return yield* new Unauthorized();
      }

      const state = yield* shelves.get(SHELF);

      return {
        ...stockOf(state),
        counts: SWAG_SKUS.map((sku) => ({
          sku,
          count: countOf(state, sku),
          approved: approvedOf(state, sku),
          shipped: shippedOf(state, sku),
        })),
        requests: Object.entries(state.requests)
          .filter(([, request]) => input.statuses.includes(request.status))
          .map(([requestId, request]) => ({
            requestId: RequestId.make(requestId),
            sku: request.sku,
            country: request.country,
            status: request.status,
            receivedAt: request.receivedAt,
            expiresAt: request.expiresAt,
            unitHeld: request.unitHeld,
            contactKept: request.contactKept,
            duplicateAddressHint: request.duplicateAddressHint,
          }))
          .toSorted((left, right) => left.receivedAt - right.receivedAt),
      };
    });
  })
);
