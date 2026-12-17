import {
  Clock,
  Context,
  Data,
  Effect,
  Layer,
  Option,
  Redacted,
  Result,
  Schema,
} from "effect";
import { Base64Url } from "effect/encoding";

import { CorpusAccessDenied, InvalidSessionToken } from "./schema.js";

const SessionClaimsSchema = Schema.Struct({
  expiresAt: Schema.Finite,
  issuedAt: Schema.Finite,
  scope: Schema.Literal("private-wiki"),
});

export type SessionClaims = typeof SessionClaimsSchema.Type;

const decodeSessionClaims = Schema.decodeUnknownOption(
  Schema.fromJsonString(SessionClaimsSchema)
);

const encodeSessionClaims = Schema.encodeEffect(
  Schema.fromJsonString(SessionClaimsSchema)
);

const encoder = new TextEncoder();

const importHmacKey = (secret: string) =>
  Effect.promise(() =>
    crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
      { hash: "SHA-256", name: "HMAC" },
      false,
      ["sign", "verify"]
    )
  );

type HmacKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;

const constantTimeEqual = (
  key: HmacKey,
  expected: string,
  candidate: string
): Effect.Effect<boolean> =>
  Effect.gen(function* verifyConstantTime() {
    const mac = yield* Effect.promise(() =>
      crypto.subtle.sign(
        "HMAC",
        key,
        encoder.encode(`private-wiki:passphrase:v1\0${expected}`)
      )
    );

    return yield* Effect.promise(() =>
      crypto.subtle.verify(
        "HMAC",
        key,
        mac,
        encoder.encode(`private-wiki:passphrase:v1\0${candidate}`)
      )
    );
  });

export type GateDecisionValue = Data.TaggedEnum<{
  readonly Allowed: { readonly via: "bearer" | "cookie" | "open" };
  readonly BootstrapRedirect: {
    readonly location: string;
    readonly setCookie: string;
  };
  readonly Challenge: {
    readonly reason: "invalid-credentials" | "missing-credentials";
  };
}>;

export const GateDecision = Data.taggedEnum<GateDecisionValue>();

export interface AccessGatePolicy {
  readonly cookieName: string;
  readonly gated: boolean;
  readonly headers: Readonly<Record<string, string>>;
  readonly publicHealthz: boolean;
  readonly queryParam: string;
}

export interface AccessGateService {
  readonly authenticate: (
    passphrase: string
  ) => Effect.Effect<string, CorpusAccessDenied>;
  readonly check: (request: Request) => Effect.Effect<GateDecisionValue>;
  readonly clearCookie: () => string;
  readonly policy: AccessGatePolicy;
}

export interface PassphraseGateOptions {
  readonly allowBearer?: boolean | undefined;
  readonly cookieName?: string | undefined;
  readonly passphrase: Redacted.Redacted;
  readonly publicHealthz?: boolean | undefined;
  readonly queryParam?: string | undefined;
  readonly secureCookie?: boolean | undefined;
  readonly signingSecret?: Redacted.Redacted | undefined;
  readonly ttlSeconds?: number | undefined;
}

const DEFAULT_COOKIE_NAME = "pw_session";

const DEFAULT_QUERY_PARAM = "k";

const DEFAULT_TTL_SECONDS = 30 * 24 * 60 * 60;

export const PRIVATE_NO_STORE_HEADERS = {
  "cache-control": "private, no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow",
} as const satisfies Readonly<Record<string, string>>;

export const PRIVATE_NO_CACHE_HEADERS = {
  "cache-control": "private, no-cache",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow",
} as const satisfies Readonly<Record<string, string>>;

const parseCookieValue = (
  header: string | null,
  name: string
): string | undefined => {
  if (header === null || header === "") {
    return undefined;
  }

  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const splitAt = trimmed.indexOf("=");

    if (splitAt <= 0) {
      continue;
    }

    const key = trimmed.slice(0, splitAt).trim();

    if (key === name) {
      return trimmed.slice(splitAt + 1).trim();
    }
  }

  return undefined;
};

const parseBearer = (header: string | null): string | undefined => {
  if (header === null) {
    return undefined;
  }

  const match = /^Bearer\s+(?<token>\S+)$/iu.exec(header.trim());

  return match?.groups?.token;
};

const formatCookie = (
  name: string,
  value: string,
  maxAgeSeconds: number,
  secure: boolean
): string => {
  const attributes = [
    `${name}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${String(Math.max(0, Math.floor(maxAgeSeconds)))}`,
  ];

  if (secure) {
    attributes.push("Secure");
  }

  return attributes.join("; ");
};

const strippedQueryLocation = (url: URL, queryParam: string): string => {
  const clean = new URL(url.href);
  clean.searchParams.delete(queryParam);
  const query = clean.searchParams.toString();

  return `${clean.pathname}${query === "" ? "" : `?${query}`}`;
};

export class AccessGate extends Context.Service<
  AccessGate,
  AccessGateService
>()("@rat-stack/private-wiki/gate/AccessGate") {
  static readonly open: Layer.Layer<AccessGate> = Layer.succeed(
    AccessGate,
    AccessGate.of({
      authenticate: Effect.fn("AccessGate.authenticate")(() =>
        Effect.succeed("")
      ),
      check: Effect.fn("AccessGate.check")(() =>
        Effect.succeed(GateDecision.Allowed({ via: "open" }))
      ),
      clearCookie: () => "",
      policy: {
        cookieName: DEFAULT_COOKIE_NAME,
        gated: false,
        headers: PRIVATE_NO_CACHE_HEADERS,
        publicHealthz: true,
        queryParam: DEFAULT_QUERY_PARAM,
      },
    })
  );

  static readonly fromPassphrase = (
    options: PassphraseGateOptions
  ): Layer.Layer<AccessGate> =>
    Layer.effect(
      AccessGate,
      Effect.gen(function* makePassphraseGate() {
        const expectedPassphrase = Redacted.value(options.passphrase);

        if (expectedPassphrase.trim() === "") {
          return yield* Effect.die(
            new RangeError(
              "AccessGate.fromPassphrase requires a non-empty passphrase."
            )
          );
        }

        const cookieName = options.cookieName ?? DEFAULT_COOKIE_NAME;
        const queryParam = options.queryParam ?? DEFAULT_QUERY_PARAM;

        const ttlSeconds = Math.max(
          60,
          options.ttlSeconds ?? DEFAULT_TTL_SECONDS
        );

        const secureCookie = options.secureCookie ?? true;
        const allowBearer = options.allowBearer ?? true;
        const publicHealthz = options.publicHealthz ?? false;

        const rawSecret =
          options.signingSecret === undefined
            ? `private-wiki:signing:v1\0${expectedPassphrase}`
            : Redacted.value(options.signingSecret);

        const hmacKey = yield* importHmacKey(rawSecret);

        const signSession = Effect.fn("AccessGate.signSession")(
          function* signSession() {
            const now = yield* Clock.currentTimeMillis;

            const payload = yield* encodeSessionClaims({
              expiresAt: now + ttlSeconds * 1000,
              issuedAt: now,
              scope: "private-wiki",
            }).pipe(Effect.orDie);

            const signature = yield* Effect.promise(() =>
              crypto.subtle.sign("HMAC", hmacKey, encoder.encode(payload))
            );

            return `${Base64Url.encode(payload)}.${Base64Url.encode(new Uint8Array(signature))}`;
          }
        );

        const verifySession = Effect.fn("AccessGate.verifySession")(
          function* verifySession(token: string) {
            const [encodedPayload, encodedSignature, ...rest] =
              token.split(".");

            if (
              encodedPayload === undefined ||
              encodedSignature === undefined ||
              rest.length > 0
            ) {
              return yield* new InvalidSessionToken({ reason: "malformed" });
            }

            const payload = Result.getOrUndefined(
              Base64Url.decodeString(encodedPayload)
            );

            const signature = Result.getOrUndefined(
              Base64Url.decode(encodedSignature)
            );

            if (payload === undefined || signature === undefined) {
              return yield* new InvalidSessionToken({ reason: "malformed" });
            }

            const valid = yield* Effect.promise(() =>
              crypto.subtle.verify(
                "HMAC",
                hmacKey,
                new Uint8Array(signature),
                encoder.encode(payload)
              )
            );

            if (!valid) {
              return yield* new InvalidSessionToken({ reason: "signature" });
            }

            const maybeClaims = decodeSessionClaims(payload);

            if (Option.isNone(maybeClaims)) {
              return yield* new InvalidSessionToken({ reason: "malformed" });
            }

            const claims = maybeClaims.value;
            const now = yield* Clock.currentTimeMillis;

            if (claims.expiresAt <= now) {
              return yield* new InvalidSessionToken({ reason: "expired" });
            }

            return claims;
          }
        );

        const authenticate = Effect.fn("AccessGate.authenticate")(
          function* authenticate(passphrase: string) {
            const matched = yield* constantTimeEqual(
              hmacKey,
              expectedPassphrase,
              passphrase
            );

            if (!matched) {
              return yield* new CorpusAccessDenied({
                reason: "invalid-credentials",
              });
            }

            const token = yield* signSession();

            return formatCookie(cookieName, token, ttlSeconds, secureCookie);
          }
        );

        const check = Effect.fn("AccessGate.check")(function* check(
          request: Request
        ) {
          const url = new URL(request.url);
          const queryKey = url.searchParams.get(queryParam);

          if (queryKey !== null) {
            const matched = yield* constantTimeEqual(
              hmacKey,
              expectedPassphrase,
              queryKey
            );

            if (!matched) {
              return GateDecision.Challenge({ reason: "invalid-credentials" });
            }

            const token = yield* signSession();

            return GateDecision.BootstrapRedirect({
              location: strippedQueryLocation(url, queryParam),
              setCookie: formatCookie(
                cookieName,
                token,
                ttlSeconds,
                secureCookie
              ),
            });
          }

          if (allowBearer) {
            const bearer = parseBearer(request.headers.get("authorization"));

            if (bearer !== undefined) {
              const matched = yield* constantTimeEqual(
                hmacKey,
                expectedPassphrase,
                bearer
              );

              return matched
                ? GateDecision.Allowed({ via: "bearer" })
                : GateDecision.Challenge({ reason: "invalid-credentials" });
            }
          }

          const cookieToken = parseCookieValue(
            request.headers.get("cookie"),
            cookieName
          );

          if (cookieToken !== undefined) {
            const verified = yield* verifySession(cookieToken).pipe(
              Effect.option
            );

            if (Option.isSome(verified)) {
              return GateDecision.Allowed({ via: "cookie" });
            }

            return GateDecision.Challenge({ reason: "invalid-credentials" });
          }

          return GateDecision.Challenge({ reason: "missing-credentials" });
        });

        return AccessGate.of({
          authenticate,
          check,
          clearCookie: () => formatCookie(cookieName, "", 0, secureCookie),
          policy: {
            cookieName,
            gated: true,
            headers: PRIVATE_NO_STORE_HEADERS,
            publicHealthz,
            queryParam,
          },
        });
      })
    );
}
