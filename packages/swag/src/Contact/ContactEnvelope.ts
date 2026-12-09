import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const ENVELOPE_VERSION = 1;

export const HPKE_INFO = "ratstack-swag-contact/v1";

const base64url = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/u));

export const ContactEnvelope = Schema.Struct({
  v: Schema.Literal(ENVELOPE_VERSION),
  kid: Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/u)),
  enc: base64url,
  ct: base64url,
});

export const ContactEnvelopeJson = Schema.fromJsonString(ContactEnvelope);

export const Contact = Schema.Struct({
  email: Schema.String,
  name: Schema.String,
  line1: Schema.String,
  line2: Schema.optionalKey(Schema.String),
  city: Schema.String,
  region: Schema.optionalKey(Schema.String),
  postalCode: Schema.String,
  country: Schema.String,
  phone: Schema.optionalKey(Schema.String),
});

export const ContactJson = Schema.fromJsonString(Contact);

export interface ContactBinding {
  readonly kid: string;
  readonly requestId: string;
  readonly country: string;
}

const encoder = new TextEncoder();

export const canonicalEnvelope = (envelope: typeof ContactEnvelope.Type) =>
  JSON.stringify({
    v: envelope.v,
    kid: envelope.kid,
    enc: envelope.enc,
    ct: envelope.ct,
  });

export const associatedData = (binding: ContactBinding) =>
  encoder.encode(
    JSON.stringify({
      v: ENVELOPE_VERSION,
      kid: binding.kid,
      requestId: binding.requestId,
      country: binding.country,
    })
  );

export const canonicalContact = (contact: typeof Contact.Type) =>
  JSON.stringify({
    email: contact.email,
    name: contact.name,
    line1: contact.line1,
    line2: contact.line2,
    city: contact.city,
    region: contact.region,
    postalCode: contact.postalCode,
    country: contact.country,
    phone: contact.phone,
  });

export const sha256Hex = (bytes: Uint8Array) =>
  Effect.gen(function* digestBytes() {
    const digest = yield* Digest.Digest;

    return yield* digest.digestHex(Digest.sha256, bytes);
  }).pipe(Effect.provide(Digest.layerWebCrypto));

export const envelopeDigest = (envelope: typeof ContactEnvelope.Type) =>
  sha256Hex(encoder.encode(canonicalEnvelope(envelope)));

export const kidOf = (rawPublicKey: Uint8Array) =>
  sha256Hex(rawPublicKey).pipe(Effect.map((hex) => hex.slice(0, 32)));

export const toBase64Url = (bytes: Uint8Array) => {
  let binary = "";

  for (const byte of bytes) {
    binary += String.fromCodePoint(byte);
  }

  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/[=]+$/u, "");
};

export const fromBase64Url = (text: string) => {
  const padded = text.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, "="));

  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.codePointAt(index) ?? 0;
  }

  return bytes;
};

export const arrayBufferOf = (bytes: Uint8Array) => {
  const copy = new ArrayBuffer(bytes.byteLength);

  new Uint8Array(copy).set(bytes);

  return copy;
};

export const constantTimeHexEqual = (left: string, right: string) =>
  left.length === right.length &&
  Mac.timingSafeEqual(encoder.encode(left), encoder.encode(right));
