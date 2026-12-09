import { expect, it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  canonicalEnvelope,
  envelopeDigest,
  fromBase64Url,
} from "../src/Contact/ContactEnvelope.ts";
import {
  generateDropKeys,
  openContact,
} from "../src/Contact/ContactOperator.ts";
import { sealContact } from "../src/Contact/ContactSeal.ts";
import { openCommittedEvidence } from "../src/Contact/EvidenceOperator.ts";
import { sealEvidence } from "../src/Contact/EvidenceSeal.ts";

const loneSurrogate = /\p{Cs}/u;

const Evidence = Schema.String.check(
  Schema.isMaxLength(400),
  Schema.makeFilter((value) => !loneSurrogate.test(value))
);

const requestId = "swag_0123456789abcdef0123456789abcdef";

const otherId = "swag_fedcba9876543210fedcba9876543210";

it.effect.prop(
  "sealed evidence opens only for its own request, only against the committed digest, and never as a contact",
  { evidence: Arbitrary.schema(Evidence) },
  ({ evidence }) =>
    Effect.gen(function* sealAndOpen() {
      const keys = yield* generateDropKeys;
      const privateKeys = new Map([[keys.kid, keys.privateJwk]]);
      const binding = { requestId, country: "US" };

      const envelope = yield* sealEvidence(
        fromBase64Url(keys.publicKey),
        evidence,
        binding
      );

      const evidenceDigest = yield* envelopeDigest(envelope);

      const sealed = {
        envelope: canonicalEnvelope(envelope),
        evidenceDigest,
        requestId,
        country: "US",
      };

      expect(yield* openCommittedEvidence(privateKeys, sealed)).toBe(evidence);

      const moved = yield* Effect.flip(
        openCommittedEvidence(privateKeys, { ...sealed, requestId: otherId })
      );

      const replaced = yield* sealEvidence(
        fromBase64Url(keys.publicKey),
        `${evidence} and more`,
        binding
      );

      const swapped = yield* Effect.flip(
        openCommittedEvidence(privateKeys, {
          ...sealed,
          envelope: canonicalEnvelope(replaced),
        })
      );

      const asContact = yield* Effect.flip(
        openContact(privateKeys, envelope, binding)
      );

      const contact = yield* sealContact(
        fromBase64Url(keys.publicKey),
        {
          email: "a@example.test",
          name: "A",
          line1: "1 Street",
          city: "Town",
          postalCode: "97201",
          country: "US",
        },
        binding
      );

      const asEvidence = yield* Effect.flip(
        openCommittedEvidence(privateKeys, {
          ...sealed,
          envelope: canonicalEnvelope(contact),
          evidenceDigest: yield* envelopeDigest(contact),
        })
      );

      expect(
        [moved, swapped, asContact, asEvidence].map((e) => e.reason)
      ).toEqual(["rejected", "digest_mismatch", "rejected", "rejected"]);
    }),
  { arbitrary: { runs: 10 } }
);
