import {
  Aes256Gcm,
  CipherSuite,
  DhkemP256HkdfSha256,
  HkdfSha256,
} from "@hpke/core";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  arrayBufferOf,
  associatedData,
  canonicalContact,
  ContactEnvelopeJson,
  ContactJson,
  constantTimeHexEqual,
  ENVELOPE_VERSION,
  envelopeDigest,
  fromBase64Url,
  HPKE_INFO,
  kidOf,
  toBase64Url,
} from "./ContactEnvelope.ts";
import type {
  ContactBinding,
  ContactEnvelope,
  Contact,
} from "./ContactEnvelope.ts";

export class ContactSealFailed extends Schema.TaggedError<
  ContactSealFailed,
  { readonly brand: unique symbol }
>()("ContactSealFailed", {}) {}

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

const encoder = new TextEncoder();

const decoder = new TextDecoder();

const info = encoder.encode(HPKE_INFO);

export const makeSuite = () =>
  new CipherSuite({
    kem: new DhkemP256HkdfSha256(),
    kdf: new HkdfSha256(),
    aead: new Aes256Gcm(),
  });

export const PrivateJwk = Schema.Struct({
  kty: Schema.Literal("EC"),
  crv: Schema.Literal("P-256"),
  x: Schema.String,
  y: Schema.String,
  d: Schema.String,
});

const P256 = { name: "ECDH", namedCurve: "P-256" } as const;

const attempt = <A, E>(run: () => Promise<A>, fail: () => E) =>
  Effect.tryPromise({ try: run, catch: fail });

const sealFailed = () => new ContactSealFailed();

const openRejected = () => new ContactOpenFailed({ reason: "rejected" });

export const isSealKey = (rawPublicKey: Uint8Array) =>
  attempt(
    () =>
      crypto.subtle.importKey(
        "raw",
        arrayBufferOf(rawPublicKey),
        P256,
        true,
        []
      ),
    sealFailed
  ).pipe(
    Effect.as(rawPublicKey.length === 65),
    Effect.orElseSucceed(() => false)
  );

export const sealContact = (
  rawPublicKey: Uint8Array,
  contact: typeof Contact.Type,
  binding: Omit<ContactBinding, "kid">
) =>
  Effect.gen(function* seal() {
    const kid = yield* kidOf(rawPublicKey);
    const suite = makeSuite();

    const recipientPublicKey = yield* attempt(
      () =>
        crypto.subtle.importKey(
          "raw",
          arrayBufferOf(rawPublicKey),
          P256,
          true,
          []
        ),
      sealFailed
    );

    const sealed = yield* attempt(
      () =>
        suite.seal(
          { recipientPublicKey, info },
          encoder.encode(canonicalContact(contact)),
          associatedData({ ...binding, kid })
        ),
      sealFailed
    );

    return {
      v: ENVELOPE_VERSION,
      kid,
      enc: toBase64Url(new Uint8Array(sealed.enc)),
      ct: toBase64Url(new Uint8Array(sealed.ct)),
    } satisfies typeof ContactEnvelope.Type;
  });

export const openContact = (
  privateKeys: ReadonlyMap<string, typeof PrivateJwk.Type>,
  envelope: typeof ContactEnvelope.Type,
  binding: Omit<ContactBinding, "kid">
) =>
  Effect.gen(function* open() {
    const privateKey = privateKeys.get(envelope.kid);

    if (privateKey === undefined) {
      return yield* new ContactOpenFailed({ reason: "unknown_kid" });
    }

    const suite = makeSuite();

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
            info,
          },
          fromBase64Url(envelope.ct),
          associatedData({ ...binding, kid: envelope.kid })
        ),
      openRejected
    );

    return yield* Schema.decodeEffect(ContactJson)(
      decoder.decode(plaintext)
    ).pipe(
      // oxlint-disable-next-line anti-slop-effect/require-cause-when-narrowing -- the cause would carry decrypted contact text
      Effect.mapError(() => new ContactOpenFailed({ reason: "bad_envelope" }))
    );
  });

export const generateDropKeys = Effect.gen(function* generate() {
  const pair = yield* attempt(
    () => crypto.subtle.generateKey(P256, true, ["deriveBits"]),
    sealFailed
  );

  const rawPublic = new Uint8Array(
    yield* attempt(
      () => crypto.subtle.exportKey("raw", pair.publicKey),
      sealFailed
    )
  );

  const exported: unknown = yield* attempt(
    () => crypto.subtle.exportKey("jwk", pair.privateKey),
    sealFailed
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

export const openCommittedContact = (
  privateKeys: ReadonlyMap<string, typeof PrivateJwk.Type>,
  sealed: {
    readonly envelope: string;
    readonly contactDigest: string;
    readonly requestId: string;
    readonly country: string;
  }
) =>
  Effect.gen(function* openCommitted() {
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
  });
