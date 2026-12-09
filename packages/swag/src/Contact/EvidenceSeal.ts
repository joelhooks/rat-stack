import * as Effect from "effect/Effect";

import type { ContactBinding } from "./ContactEnvelope.ts";
import { sealPlaintext } from "./ContactSeal.ts";

export const EVIDENCE_HPKE_INFO = "ratstack-swag-evidence/v1";

export const evidenceInfo = new TextEncoder().encode(EVIDENCE_HPKE_INFO);

export const sealEvidence = Effect.fn("sealEvidence")(function* sealEvidence(
  rawPublicKey: Uint8Array,
  evidence: string,
  binding: Omit<ContactBinding, "kid">
) {
  return yield* sealPlaintext(rawPublicKey, evidence, binding, evidenceInfo);
});
