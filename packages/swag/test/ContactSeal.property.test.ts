import { expect, it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { Contact } from "../src/Contact/ContactEnvelope.ts";
import {
  canonicalEnvelope,
  envelopeDigest,
  fromBase64Url,
} from "../src/Contact/ContactEnvelope.ts";
import {
  generateDropKeys,
  openCommittedContact,
  openContact,
} from "../src/Contact/ContactOperator.ts";
import { sealContact } from "../src/Contact/ContactSeal.ts";

const Field = Schema.String.check(Schema.isMaxLength(40));

const GeneratedContact = Schema.Struct({
  email: Field,
  name: Field,
  line1: Field,
  line2: Schema.optionalKey(Field),
  city: Field,
  region: Schema.optionalKey(Field),
  postalCode: Field,
  country: Schema.Literals(["US", "CA"]),
  phone: Schema.optionalKey(Field),
});

const binding = (requestId: string, country: string) => ({
  requestId,
  country,
});

it.effect.prop(
  "a sealed contact opens only for the request and country it was sealed for, and only when its digest matches the committed one",
  { contact: Arbitrary.schema(GeneratedContact) },
  ({ contact }) =>
    Effect.gen(function* sealAndOpen() {
      const keys = yield* generateDropKeys;
      const privateKeys = new Map([[keys.kid, keys.privateJwk]]);
      const requestId = "swag_0123456789abcdef0123456789abcdef";
      const otherId = "swag_fedcba9876543210fedcba9876543210";
      const typed: typeof Contact.Type = contact;

      const envelope = yield* sealContact(
        fromBase64Url(keys.publicKey),
        typed,
        binding(requestId, contact.country)
      );

      const contactDigest = yield* envelopeDigest(envelope);

      const opened = yield* openCommittedContact(privateKeys, {
        envelope: canonicalEnvelope(envelope),
        contactDigest,
        requestId,
        country: contact.country,
      });

      expect(opened).toEqual(typed);

      const swapped = yield* Effect.flip(
        openContact(privateKeys, envelope, binding(otherId, contact.country))
      );

      const moved = yield* Effect.flip(
        openContact(privateKeys, envelope, binding(requestId, "GB"))
      );

      const foreign = yield* Effect.flip(
        openContact(new Map(), envelope, binding(requestId, contact.country))
      );

      const replaced = yield* sealContact(
        fromBase64Url(keys.publicKey),
        { ...typed, line1: "1 Attacker Way" },
        binding(requestId, contact.country)
      );

      const substituted = yield* Effect.flip(
        openCommittedContact(privateKeys, {
          envelope: canonicalEnvelope(replaced),
          contactDigest,
          requestId,
          country: contact.country,
        })
      );

      expect([swapped.reason, moved.reason, foreign.reason]).toEqual([
        "rejected",
        "rejected",
        "unknown_kid",
      ]);
      expect(substituted.reason).toBe("digest_mismatch");
    }),
  { arbitrary: { runs: 25 } }
);
