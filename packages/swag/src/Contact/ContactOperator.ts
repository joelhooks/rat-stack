import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  arrayBufferOf,
  associatedData,
  ContactEnvelopeJson,
  ContactJson,
  constantTimeHexEqual,
  envelopeDigest,
  fromBase64Url,
  kidOf,
  toBase64Url,
} from "./ContactEnvelope.ts";
import type { ContactBinding, ContactEnvelope } from "./ContactEnvelope.ts";
import {
  attempt,
  ContactSealFailed,
  info,
  hpkeSuite,
  P256,
  PrivateJwk,
} from "./ContactSeal.ts";

export class ContactOpenFailed extends Schema.TaggedError<
  ContactOpenFailed,
  { readonly brand: unique symbol }
>()("ContactOpenFailed", {
  reason: Schema.Literals([
    "unknown_kid",
    "bad_envelope",
    "digest_mismatch",
    "rejected",
  ]),
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

const decoder = new TextDecoder();

const openRejected = () => new ContactOpenFailed({ reason: "rejected" });

export const openPlaintext = Effect.fn("openPlaintext")(function* openPlaintext(
  privateKeys: ReadonlyMap<string, typeof PrivateJwk.Type>,
  envelope: typeof ContactEnvelope.Type,
  binding: Omit<ContactBinding, "kid">,
  openInfo: Uint8Array
) {
  const privateKey = privateKeys.get(envelope.kid);

  if (privateKey === undefined) {
    return yield* new ContactOpenFailed({ reason: "unknown_kid" });
  }

  const suite = hpkeSuite();

  const recipientKey = yield* attempt(
    () =>
      crypto.subtle.importKey("jwk", privateKey, P256, true, ["deriveBits"]),
    openRejected
  );

  const plaintext = yield* attempt(
    () =>
      suite.open(
        {
          recipientKey,
          enc: arrayBufferOf(fromBase64Url(envelope.enc)),
          info: openInfo,
        },
        fromBase64Url(envelope.ct),
        associatedData({ ...binding, kid: envelope.kid })
      ),
    openRejected
  );

  return decoder.decode(plaintext);
});

export const openContact = Effect.fn("openContact")(function* openContact(
  privateKeys: ReadonlyMap<string, typeof PrivateJwk.Type>,
  envelope: typeof ContactEnvelope.Type,
  binding: Omit<ContactBinding, "kid">
) {
  const plaintext = yield* openPlaintext(privateKeys, envelope, binding, info);

  return yield* Schema.decodeEffect(ContactJson)(plaintext).pipe(
    // oxlint-disable-next-line anti-slop-effect/require-cause-when-narrowing -- the cause would carry decrypted contact text
    Effect.mapError(() => new ContactOpenFailed({ reason: "bad_envelope" }))
  );
});

export const openCommittedContact = Effect.fn("openCommittedContact")(
  function* openCommittedContact(
    privateKeys: ReadonlyMap<string, typeof PrivateJwk.Type>,
    sealed: {
      readonly envelope: string;
      readonly contactDigest: string;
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
        sealed.contactDigest
      )
    ) {
      return yield* new ContactOpenFailed({ reason: "digest_mismatch" });
    }

    return yield* openContact(privateKeys, envelope, {
      requestId: sealed.requestId,
      country: sealed.country,
    });
  }
);

export const generateDropKeys = Effect.gen(function* generate() {
  const pair = yield* attempt(
    () => crypto.subtle.generateKey(P256, true, ["deriveBits"]),
    () => new ContactSealFailed()
  );

  const rawPublic = new Uint8Array(
    yield* attempt(
      () => crypto.subtle.exportKey("raw", pair.publicKey),
      () => new ContactSealFailed()
    )
  );

  const exported: unknown = yield* attempt(
    () => crypto.subtle.exportKey("jwk", pair.privateKey),
    () => new ContactSealFailed()
  );

  const privateJwk = yield* Schema.decodeUnknownEffect(PrivateJwk)(
    exported
  ).pipe(
    // oxlint-disable-next-line anti-slop-effect/require-cause-when-narrowing -- the cause would carry private key material
    Effect.mapError(() => new ContactSealFailed())
  );

  return {
    kid: yield* kidOf(rawPublic),
    publicKey: toBase64Url(rawPublic),
    privateJwk,
  };
});
