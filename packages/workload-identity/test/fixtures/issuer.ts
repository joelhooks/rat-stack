import { Effect } from "effect";
import {
  createLocalJWKSet,
  exportJWK,
  exportSPKI,
  generateKeyPair,
  SignJWT,
  UnsecuredJWT,
} from "jose";
import type { JWTPayload } from "jose";

export type SigningAlgorithm = "ES256" | "RS256";

const published = {
  ES256: await generateKeyPair("ES256", { extractable: true }),
  RS256: await generateKeyPair("RS256", { extractable: true }),
};

const unpublished = {
  ES256: await generateKeyPair("ES256"),
  RS256: await generateKeyPair("RS256"),
};

const keyId = (algorithm: SigningAlgorithm) => `published-${algorithm}`;

export const publicKeySet = {
  keys: [
    {
      ...(await exportJWK(published.ES256.publicKey)),
      alg: "ES256",
      kid: keyId("ES256"),
      use: "sig",
    },
    {
      ...(await exportJWK(published.RS256.publicKey)),
      alg: "RS256",
      kid: keyId("RS256"),
      use: "sig",
    },
  ],
};

export const publishedKeys = createLocalJWKSet(publicKeySet);

const publicKeyText = {
  ES256: await exportSPKI(published.ES256.publicKey),
  RS256: await exportSPKI(published.RS256.publicKey),
};

export const signToken = (
  algorithm: SigningAlgorithm,
  claims: JWTPayload,
  kid = keyId(algorithm)
) =>
  Effect.promise(() =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: algorithm, kid, typ: "JWT" })
      .sign(published[algorithm].privateKey)
  );

export const signWithUnpublishedKey = (
  algorithm: SigningAlgorithm,
  claims: JWTPayload
) =>
  Effect.promise(() =>
    new SignJWT(claims)
      .setProtectedHeader({
        alg: algorithm,
        kid: keyId(algorithm),
        typ: "JWT",
      })
      .sign(unpublished[algorithm].privateKey)
  );

export const signWithPublicKeyAsSecret = (
  algorithm: SigningAlgorithm,
  claims: JWTPayload
) =>
  Effect.promise(() =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "HS256", kid: keyId(algorithm), typ: "JWT" })
      .sign(new TextEncoder().encode(publicKeyText[algorithm]))
  );

export const leaveUnsigned = (claims: JWTPayload) =>
  Effect.sync(() => new UnsecuredJWT(claims).encode());

export const swapPayload = (token: string, claims: JWTPayload) => {
  const [header, , signature] = token.split(".");
  const [, payload] = new UnsecuredJWT(claims).encode().split(".");

  return [header, payload, signature].join(".");
};
