import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { Operator } from "../Operator.context.ts";
import { OperatorToken } from "../Operator.middleware.ts";
import { RequestNotFound } from "../Shelf/RequestNotFound.rejection.ts";
import { Shelf } from "../Shelf/Shelf.aggregate.ts";
import { SHELF } from "../Shelf/Shelf.id.ts";
import { ContactDigest, Country, Kid, RequestId } from "../Shelf/SwagValues.ts";
import { Unauthorized } from "../Unauthorized.rejection.ts";
import { ContactVault } from "./ContactVault.ts";

export class ContactMissing extends Domain.Rejection(
  "ContactMissing",
  {},
  {
    httpApiStatus: 404,
    description:
      "The request is open but its sealed contact never reached the vault. Decline it as unrecoverable_contact.",
  }
) {}

export const SealedContact = Schema.Struct({
  requestId: RequestId,
  country: Country,
  kid: Kid,
  contactDigest: ContactDigest,
  envelope: Schema.String,
});

export class SwagContact extends Domain.Query(
  "SwagContact",
  {
    input: { requestId: RequestId },
    success: SealedContact,
    middleware: [OperatorToken],
    rejects: [Unauthorized, RequestNotFound, ContactMissing],
  },
  {
    description:
      "One request's sealed contact and the digest the Shelf committed for it. Open it only with the operator script, after RecordContactRead.",
  }
) {}

export const SwagContactLive = SwagContact.toLayer(
  Effect.gen(function* swagContactHandler() {
    const shelves = yield* Shelf;
    const vault = yield* ContactVault;

    return Effect.fn("SwagContact.handle")(function* handle(input) {
      if (Option.isNone(yield* Effect.serviceOption(Operator))) {
        return yield* new Unauthorized();
      }

      const request = (yield* shelves.get(SHELF)).requests[input.requestId];

      if (request === undefined || !request.contactKept) {
        return yield* new RequestNotFound();
      }

      const envelope = yield* vault.read(input.requestId);

      if (Option.isNone(envelope)) {
        return yield* new ContactMissing();
      }

      return {
        requestId: input.requestId,
        country: request.country,
        kid: request.kid,
        contactDigest: request.contactDigest,
        envelope: envelope.value,
      };
    });
  })
);
