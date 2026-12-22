import { DateTime, Effect, Option, Schema } from "effect";
import { createRemoteJWKSet, customFetch, jwtVerify } from "jose";
import type { FetchImplementation, JWTVerifyGetKey } from "jose";

import type { AccessCredential } from "./credentials.ts";

const AccessClaims = Schema.Struct({ email: Schema.NonEmptyString });

const decodeClaims = Schema.decodeUnknownOption(AccessClaims);

export const accessKeys = (
  { teamDomain }: Pick<AccessCredential, "teamDomain">,
  fetchKeys?: FetchImplementation
): JWTVerifyGetKey =>
  createRemoteJWKSet(
    new URL(`https://${teamDomain}/cdn-cgi/access/certs`),
    fetchKeys === undefined ? {} : { [customFetch]: fetchKeys }
  );

export const verifyAccessJwt = Effect.fn("AccessJwt.verify")(
  function* verifyAccessJwt(
    { audience, emails, teamDomain }: AccessCredential,
    keys: JWTVerifyGetKey,
    assertion: string
  ) {
    const now = yield* DateTime.now;

    const verified = yield* Effect.tryPromise({
      try: () =>
        jwtVerify(assertion, keys, {
          algorithms: ["RS256"],
          audience,
          currentDate: DateTime.toDateUtc(now),
          issuer: `https://${teamDomain}`,
          requiredClaims: ["exp", "iat", "email"],
        }),
      catch: () => "refused" as const,
    }).pipe(Effect.option);

    return verified.pipe(
      Option.flatMap(({ payload }) => decodeClaims(payload)),
      Option.map(({ email }) => email.toLowerCase()),
      Option.filter((email) => emails.includes(email))
    );
  }
);
