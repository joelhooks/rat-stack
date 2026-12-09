import * as Domain from "@alchemy.run/domain";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { Intake } from "../Intake.context.ts";
import { IntakeToken } from "../Intake.middleware.ts";
import { Unauthorized } from "../Unauthorized.rejection.ts";
import { RequestNotFound } from "./RequestNotFound.rejection.ts";
import { Shelf } from "./Shelf.aggregate.ts";
import { SHELF } from "./Shelf.id.ts";
import { statusAt } from "./ShelfState.ts";
import {
  constantTimeEqual,
  RequestId,
  RequestStatus,
  SecretDigest,
  Sku,
} from "./SwagValues.ts";

export const RequestStatusReport = Schema.Struct({
  requestId: RequestId,
  sku: Sku,
  status: RequestStatus,
  contactKept: Schema.Boolean,
  wallShown: Schema.Boolean,
});

export class SwagRequestStatus extends Domain.Query(
  "SwagRequestStatus",
  {
    input: { requestId: RequestId, secretDigest: SecretDigest },
    success: RequestStatusReport,
    middleware: [IntakeToken],
    rejects: [Unauthorized, RequestNotFound],
  },
  {
    description:
      "One request's status, checked against the digest of its receipt secret, read from the Shelf's latest state.",
  }
) {}

export const SwagRequestStatusLive = SwagRequestStatus.toLayer(
  Effect.gen(function* swagRequestStatusHandler() {
    const shelves = yield* Shelf;

    return Effect.fn("SwagRequestStatus.handle")(function* handle(input) {
      if (Option.isNone(yield* Effect.serviceOption(Intake))) {
        return yield* new Unauthorized();
      }

      const state = yield* shelves.get(SHELF);
      const request = state.requests[input.requestId];

      if (
        request === undefined ||
        !constantTimeEqual(request.secretDigest, input.secretDigest)
      ) {
        return yield* new RequestNotFound();
      }

      return {
        requestId: input.requestId,
        sku: request.sku,
        status: statusAt(request, yield* Clock.currentTimeMillis),
        contactKept: request.contactKept,
        wallShown:
          request.published !== undefined && request.wallHidden !== true,
      };
    });
  })
);
