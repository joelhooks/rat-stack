import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  ContactEnvelopeJson,
  constantTimeHexEqual,
  envelopeDigest,
} from "./ContactEnvelope.ts";
import { ContactOpenFailed, openPlaintext } from "./ContactOperator.ts";
import type { PrivateJwk } from "./ContactSeal.ts";
import { evidenceInfo } from "./EvidenceSeal.ts";

export const openCommittedEvidence = Effect.fn("openCommittedEvidence")(
  function* openCommittedEvidence(
    privateKeys: ReadonlyMap<string, typeof PrivateJwk.Type>,
    sealed: {
      readonly envelope: string;
      readonly evidenceDigest: string;
      readonly requestId: string;
      readonly country: string;
    }
  ) {
    const envelope = yield* Schema.decodeEffect(ContactEnvelopeJson)(
      sealed.envelope
    ).pipe(
      Effect.mapError(
        (cause) => new ContactOpenFailed({ reason: "bad_envelope", cause })
      )
    );

    if (
      !constantTimeHexEqual(
        yield* envelopeDigest(envelope),
        sealed.evidenceDigest
      )
    ) {
      return yield* new ContactOpenFailed({ reason: "digest_mismatch" });
    }

    return yield* openPlaintext(
      privateKeys,
      envelope,
      { requestId: sealed.requestId, country: sealed.country },
      evidenceInfo
    );
  }
);
