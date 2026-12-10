import { Context, Effect, Layer, Redacted, Result, Schema } from "effect";
import { Base64Url, Hex } from "effect/encoding";

import { InvalidInterestToken } from "./invalid-interest-token.js";

const Claims = Schema.Struct({
  address: Schema.String,
  expiresAt: Schema.Finite,
});

export type InterestClaims = typeof Claims.Type;

const encoder = new TextEncoder();

const decodeClaims = Schema.decodeUnknownEffect(Schema.fromJsonString(Claims));

const encodeClaims = Schema.encodeEffect(Schema.fromJsonString(Claims));

const importKey = (secret: Redacted.Redacted) =>
  Effect.promise(() =>
    crypto.subtle.importKey(
      "raw",
      encoder.encode(Redacted.value(secret)),
      { hash: "SHA-256", name: "HMAC" },
      false,
      ["sign", "verify"]
    )
  );

export class InterestTokens extends Context.Service<
  InterestTokens,
  {
    readonly digest: (
      label: "ip" | "ua" | "agent" | "agent-contact-key",
      value: string
    ) => Effect.Effect<string>;
    readonly sign: (claims: InterestClaims) => Effect.Effect<string>;
    readonly verify: (
      token: string,
      now: number
    ) => Effect.Effect<InterestClaims, InvalidInterestToken>;
  }
>()("@rat-stack/core/interest-token/InterestTokens") {
  static readonly layer = (secret: Redacted.Redacted) =>
    Layer.effect(
      this,
      Effect.gen(function* makeInterestTokens() {
        // oxlint-disable-next-line rat-stack-patterns/no-shared-pending-cache -- This service caches CryptoKey import from a fixed secret with no request-bound I/O.
        const loadKey = yield* Effect.cached(importKey(secret));

        const sign = Effect.fn("InterestTokens.sign")(function* sign(
          claims: InterestClaims
        ) {
          const key = yield* loadKey;
          const payload = yield* encodeClaims(claims).pipe(Effect.orDie);

          const signature = yield* Effect.promise(() =>
            crypto.subtle.sign("HMAC", key, encoder.encode(payload))
          );

          return `${Base64Url.encode(payload)}.${Base64Url.encode(new Uint8Array(signature))}`;
        });

        const verify = Effect.fn("InterestTokens.verify")(function* verify(
          token: string,
          now: number
        ) {
          const [encodedPayload, encodedSignature, ...rest] = token.split(".");

          if (
            encodedPayload === undefined ||
            encodedSignature === undefined ||
            rest.length > 0
          ) {
            return yield* new InvalidInterestToken({ reason: "malformed" });
          }

          const payload = Result.getOrUndefined(
            Base64Url.decodeString(encodedPayload)
          );

          const signature = Result.getOrUndefined(
            Base64Url.decode(encodedSignature)
          );

          if (payload === undefined || signature === undefined) {
            return yield* new InvalidInterestToken({ reason: "malformed" });
          }

          const key = yield* loadKey;

          const valid = yield* Effect.promise(() =>
            crypto.subtle.verify(
              "HMAC",
              key,
              new Uint8Array(signature),
              encoder.encode(payload)
            )
          );

          if (!valid) {
            return yield* new InvalidInterestToken({ reason: "signature" });
          }

          const claims = yield* decodeClaims(payload).pipe(
            Effect.mapError(
              // oxlint-disable-next-line anti-slop-effect/require-cause-when-narrowing -- Token parse errors contain the signed address payload and must not expose it in responses or logs.
              () => new InvalidInterestToken({ reason: "malformed" })
            )
          );

          return claims.expiresAt <= now
            ? yield* new InvalidInterestToken({ reason: "expired" })
            : claims;
        });

        const digest = Effect.fn("InterestTokens.digest")(function* digest(
          label: "ip" | "ua" | "agent" | "agent-contact-key",
          value: string
        ) {
          const key = yield* loadKey;

          const mac = yield* Effect.promise(() =>
            crypto.subtle.sign(
              "HMAC",
              key,
              encoder.encode(`ratstack:intake:${label}:v1\0${value}`)
            )
          );

          return Hex.encode(new Uint8Array(mac));
        });

        return { digest, sign, verify } as const;
      })
    );
}
