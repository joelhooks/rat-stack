import * as Domain from "@alchemy.run/domain";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import { Operator } from "../Operator.context.ts";
import { OperatorToken } from "../Operator.middleware.ts";
import { Unauthorized } from "../Unauthorized.rejection.ts";
import {
  AdoptionKind,
  MutantGenre,
  ProofKind,
  Severity,
  SinCategory,
  SinLanguage,
  SwagAgent,
  WallChoice,
} from "./Qualification.ts";
import { Shelf } from "./Shelf.aggregate.ts";
import { SHELF } from "./Shelf.id.ts";
import { approvedOf, countOf, shippedOf, statusAt } from "./ShelfState.ts";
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
  proofKind: Schema.optionalKey(ProofKind),
  sinCategory: Schema.optionalKey(SinCategory),
  mutantGenre: Schema.optionalKey(MutantGenre),
  severity: Schema.optionalKey(Severity),
  language: Schema.optionalKey(SinLanguage),
  agent: Schema.optionalKey(SwagAgent),
  adoptionKinds: Schema.Array(AdoptionKind),
  wall: Schema.optionalKey(WallChoice),
  published: Schema.Boolean,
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
      "The requests in the given statuses, with counts and stock: most declared adoption kinds first, then oldest first. Shows enums and the country only, never an address or any evidence text.",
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
      const nowMillis = yield* Clock.currentTimeMillis;

      return {
        ...stockOf(state),
        counts: SWAG_SKUS.map((sku) => ({
          sku,
          count: countOf(state, sku),
          approved: approvedOf(state, sku),
          shipped: shippedOf(state, sku),
        })),
        requests: Object.entries(state.requests)
          .map(
            ([requestId, request]) =>
              [requestId, request, statusAt(request, nowMillis)] as const
          )
          .filter((entry) => input.statuses.includes(entry[2]))
          .map(([requestId, request, status]) => ({
            requestId: RequestId.make(requestId),
            sku: request.sku,
            country: request.country,
            status,
            receivedAt: request.receivedAt,
            expiresAt: request.expiresAt,
            unitHeld: request.unitHeld,
            contactKept: request.contactKept,
            duplicateAddressHint: request.duplicateAddressHint,
            ...Struct.pick(request, [
              "proofKind",
              "sinCategory",
              "mutantGenre",
              "severity",
              "language",
              "agent",
              "wall",
            ]),
            adoptionKinds: request.adoptionKinds ?? [],
            published: request.published !== undefined,
          }))
          .toSorted(
            (left, right) =>
              right.adoptionKinds.length - left.adoptionKinds.length ||
              left.receivedAt - right.receivedAt
          ),
      };
    });
  })
);
