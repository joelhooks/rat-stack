import { DateTime, Duration, Effect, Option, Predicate } from "effect";
import { createRemoteJWKSet, customFetch, errors, jwtVerify } from "jose";
import type { FetchImplementation, JWTPayload, JWTVerifyGetKey } from "jose";

import { IdentityRefused } from "./identity-refused.ts";
import { IssuerKeysUnavailable } from "./issuer-keys-unavailable.ts";

type Reason = IdentityRefused["reason"];

export interface IssuerProfile<Claims> {
  readonly algorithm: "ES256" | "RS256";
  readonly audience: string;
  readonly decodeClaims: (payload: JWTPayload) => Option.Option<Claims>;
  readonly issuer: string;
  readonly maxAge: Duration.Duration;
  readonly requiredTimes: readonly ("exp" | "iat" | "nbf")[];
}

export interface CallerCheck<Claims, Caller> {
  readonly authorize: (claims: Claims) => Option.Option<Caller>;
  readonly keys: JWTVerifyGetKey;
  readonly profile: IssuerProfile<Claims>;
}

const clockDrift = Duration.seconds(5);

const refuseToken = (reason: Reason) =>
  new IdentityRefused({ reason, stage: "token" });

const reasonByCode = new Map<string, Reason>([
  [errors.JOSEAlgNotAllowed.code, "algorithm"],
  [errors.JOSENotSupported.code, "malformed"],
  [errors.JWKSMultipleMatchingKeys.code, "unknown-key"],
  [errors.JWKSNoMatchingKey.code, "unknown-key"],
  [errors.JWSInvalid.code, "malformed"],
  [errors.JWSSignatureVerificationFailed.code, "signature"],
  [errors.JWTExpired.code, "expired"],
  [errors.JWTInvalid.code, "malformed"],
]);

const reasonByFailedClaim = new Map<string, Reason>([
  ["aud", "audience"],
  ["iss", "issuer"],
  ["nbf", "not-yet-valid"],
]);

const keysFault = (code: string): IssuerKeysUnavailable["reason"] => {
  if (code === errors.JWKSTimeout.code) {
    return "timeout";
  }

  return code === errors.JWKSInvalid.code || code === errors.JWKInvalid.code
    ? "unusable"
    : "unreachable";
};

const joseFault = (fault: errors.JOSEError) => {
  if (fault instanceof errors.JWTClaimValidationFailed) {
    return refuseToken(
      fault.reason === "check_failed"
        ? (reasonByFailedClaim.get(fault.claim) ?? "claims")
        : "claims"
    );
  }

  const reason = reasonByCode.get(fault.code);

  return reason === undefined
    ? new IssuerKeysUnavailable({
        reason: keysFault(fault.code),
        stage: "keys",
      })
    : refuseToken(reason);
};

const verifyToken = Effect.fnUntraced(function* verifyToken<Claims>(
  profile: IssuerProfile<Claims>,
  keys: JWTVerifyGetKey,
  token: string
) {
  const now = yield* DateTime.now;

  const { payload } = yield* Effect.tryPromise({
    try: () =>
      jwtVerify(token, keys, {
        algorithms: [profile.algorithm],
        audience: profile.audience,
        clockTolerance: Duration.toSeconds(clockDrift),
        currentDate: DateTime.toDateUtc(now),
        issuer: profile.issuer,
        requiredClaims: [...profile.requiredTimes],
      }),
    catch: (fault) =>
      fault instanceof errors.JOSEError
        ? joseFault(fault)
        : new IssuerKeysUnavailable({ reason: "unreachable", stage: "keys" }),
  });

  if (!Predicate.isString(payload.aud)) {
    return yield* refuseToken("audience");
  }

  if (payload.iat === undefined) {
    return yield* refuseToken("claims");
  }

  const age = DateTime.toEpochMillis(now) - payload.iat * 1000;

  if (age < -Duration.toMillis(clockDrift)) {
    return yield* refuseToken("not-yet-valid");
  }

  if (age > Duration.toMillis(profile.maxAge)) {
    return yield* refuseToken("too-old");
  }

  const claims = profile.decodeClaims(payload);

  if (Option.isNone(claims)) {
    return yield* refuseToken("claims");
  }

  return claims.value;
});

export const identifyCaller = Effect.fnUntraced(
  function* identifyCaller<Claims, Caller>(
    { authorize, keys, profile }: CallerCheck<Claims, Caller>,
    token: string
  ) {
    const caller = authorize(yield* verifyToken(profile, keys, token));

    if (Option.isNone(caller)) {
      return yield* new IdentityRefused({
        reason: "not-granted",
        stage: "grant",
      });
    }

    return caller.value;
  },
  Effect.tapError(({ reason, stage }) =>
    Effect.annotateCurrentSpan({
      "identity.reason": reason,
      "identity.stage": stage,
    })
  )
);

export const issuerKeys = (
  url: string,
  fetchKeys?: FetchImplementation
): JWTVerifyGetKey =>
  createRemoteJWKSet(
    new URL(url),
    fetchKeys === undefined ? {} : { [customFetch]: fetchKeys }
  );
