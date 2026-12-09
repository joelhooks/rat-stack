import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { Operator } from "../Operator.context.ts";
import { OperatorToken } from "../Operator.middleware.ts";
import { EvidenceDigest } from "../Shelf/Qualification.ts";
import { RequestNotFound } from "../Shelf/RequestNotFound.rejection.ts";
import { Shelf } from "../Shelf/Shelf.aggregate.ts";
import { SHELF } from "../Shelf/Shelf.id.ts";
import { Country, Kid, RequestId } from "../Shelf/SwagValues.ts";
import { Unauthorized } from "../Unauthorized.rejection.ts";
import { ContactVault } from "./ContactVault.ts";

export class EvidenceMissing extends Domain.Rejection(
  "EvidenceMissing",
  {},
  {
    httpApiStatus: 404,
    description:
      "The request is open but its sealed evidence never reached the vault. Decline it as unrecoverable_contact.",
  }
) {}

export const SealedEvidence = Schema.Struct({
  requestId: RequestId,
  country: Country,
  kid: Kid,
  evidenceDigest: EvidenceDigest,
  envelope: Schema.String,
});

export class SwagEvidence extends Domain.Query(
  "SwagEvidence",
  {
    input: { requestId: RequestId },
    success: SealedEvidence,
    middleware: [OperatorToken],
    rejects: [Unauthorized, RequestNotFound, EvidenceMissing],
  },
  {
    description:
      "One qualified request's sealed evidence and the digest the Shelf committed for it. Reading it records no ContactRead and never touches an address. The operator script opens it for a person; no model ever reads it.",
  }
) {}

export const SwagEvidenceLive = SwagEvidence.toLayer(
  Effect.gen(function* swagEvidenceHandler() {
    const shelves = yield* Shelf;
    const vault = yield* ContactVault;

    return Effect.fn("SwagEvidence.handle")(function* handle(input) {
      if (Option.isNone(yield* Effect.serviceOption(Operator))) {
        return yield* new Unauthorized();
      }

      const request = (yield* shelves.get(SHELF)).requests[input.requestId];

      if (
        request === undefined ||
        request.evidenceDigest === undefined ||
        !request.contactKept
      ) {
        return yield* new RequestNotFound();
      }

      const envelope = yield* vault.readEvidence(input.requestId);

      if (Option.isNone(envelope)) {
        return yield* new EvidenceMissing();
      }

      return {
        requestId: input.requestId,
        country: request.country,
        kid: request.kid,
        evidenceDigest: request.evidenceDigest,
        envelope: envelope.value,
      };
    });
  })
);
