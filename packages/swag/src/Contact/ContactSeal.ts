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
  ENVELOPE_VERSION,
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

const encoder = new TextEncoder();

export const info = encoder.encode(HPKE_INFO);

export const hpkeSuite = () =>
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

export const P256 = { name: "ECDH", namedCurve: "P-256" } as const;

export const attempt = <A, E>(run: () => Promise<A>, fail: () => E) =>
  Effect.tryPromise({ try: run, catch: fail });

const sealFailed = () => new ContactSealFailed();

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

export const sealPlaintext = Effect.fn("sealPlaintext")(function* sealPlaintext(
  rawPublicKey: Uint8Array,
  plaintext: string,
  binding: Omit<ContactBinding, "kid">,
  sealInfo: Uint8Array
) {
  const kid = yield* kidOf(rawPublicKey);
  const suite = hpkeSuite();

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
        { recipientPublicKey, info: sealInfo },
        encoder.encode(plaintext),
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

export const sealContact = Effect.fn("sealContact")(function* sealContact(
  rawPublicKey: Uint8Array,
  contact: typeof Contact.Type,
  binding: Omit<ContactBinding, "kid">
) {
  return yield* sealPlaintext(
    rawPublicKey,
    canonicalContact(contact),
    binding,
    info
  );
});
