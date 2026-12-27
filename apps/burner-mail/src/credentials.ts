import { DateTime, Config, Effect, Redacted, Schema } from "effect";
import * as Digest from "effect/crypto/Digest";
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { JWTVerifyGetKey } from "jose";

const text = (name: string) =>
  Config.String(name).pipe(
    Config.withDefault(""),
    Effect.map((value) => value.trim())
  );

const secret = (name: string) =>
  Config.Redacted(name).pipe(Config.withDefault(Redacted.make("")));

const settings = Effect.all({
  BURNER_MAIL_DOMAIN: text("BURNER_MAIL_DOMAIN"),
  BURNER_MAIL_HOSTNAME: text("BURNER_MAIL_HOSTNAME"),
  BURNER_MAIL_CALLER_TOKENS: secret("BURNER_MAIL_CALLER_TOKENS"),
  BURNER_MAIL_CALLER_TOKENS_NEXT: secret("BURNER_MAIL_CALLER_TOKENS_NEXT"),
  CF_ACCESS_AUD: text("CF_ACCESS_AUD"),
  CF_ACCESS_TEAM_DOMAIN: text("CF_ACCESS_TEAM_DOMAIN"),
});

const caller = /^(?<id>[a-zA-Z0-9_-]{1,80}):(?<token>[^\s,:]{32,})$/u;

const team = /^[a-z0-9-]+\.cloudflareaccess\.com$/u;

const domainName = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u;

const bearer = /^Bearer (?<token>\S+)$/u;

const encoder = new TextEncoder();

export class InvalidCredentials extends Schema.TaggedError<
  InvalidCredentials,
  { readonly brand: unique symbol }
>()("InvalidCredentials", {}) {
  override readonly message =
    "Burner mail credentials are invalid. Caller identity must be unambiguous and Access settings must be complete. Fix: check the token lists and domains in `apps/burner-mail/.env.schema`.";
}

export const loadSettings = Effect.gen(function* loadSettings() {
  const env = yield* settings;
  const { CF_ACCESS_AUD: audience, CF_ACCESS_TEAM_DOMAIN: teamDomain } = env;
  const domain = env.BURNER_MAIL_DOMAIN.toLowerCase();
  const hostname = env.BURNER_MAIL_HOSTNAME.toLowerCase();

  if (
    (domain && !domainName.test(domain)) ||
    (hostname && !domainName.test(hostname)) ||
    ((audience || teamDomain) && (!audience || !team.test(teamDomain)))
  ) {
    return yield* new InvalidCredentials();
  }

  const credentials: { callerId: string; token: Redacted.Redacted }[] = [];
  const seen = new Set<string>();

  for (const slot of [
    env.BURNER_MAIL_CALLER_TOKENS,
    env.BURNER_MAIL_CALLER_TOKENS_NEXT,
  ]) {
    const list = Redacted.value(slot).trim();

    if (!list) {
      continue;
    }

    const names = new Set<string>();

    for (const entry of list.split(",")) {
      const parts = caller.exec(entry.trim())?.groups;

      if (
        parts?.id === undefined ||
        parts.token === undefined ||
        seen.has(parts.token) ||
        names.has(parts.id)
      ) {
        return yield* new InvalidCredentials();
      }

      seen.add(parts.token);
      names.add(parts.id);
      credentials.push({
        callerId: parts.id,
        token: Redacted.make(parts.token),
      });
    }
  }

  return { env, domain, hostname, audience, teamDomain, credentials };
});

const same = (a: Uint8Array, b: Uint8Array) => {
  let difference = 0;

  for (const [index, byte] of a.entries()) {
    // oxlint-disable-next-line no-bitwise -- Accumulate XOR differences across all 32 SHA-256 bytes without early exit.
    difference |= byte ^ (b[index] ?? 0);
  }

  return difference === 0;
};

export const authenticateWith = Effect.fnUntraced(function* authenticateWith(
  { credentials, audience, teamDomain }: Effect.Success<typeof loadSettings>,
  keys?: JWTVerifyGetKey
) {
  const digest = yield* Digest.Digest;

  const hash = (token: string) =>
    digest.digest(Digest.sha256, encoder.encode(token));

  const prepare = Effect.fnUntraced(function* prepare({
    callerId,
    token,
  }: (typeof credentials)[number]) {
    return { callerId, expected: yield* hash(Redacted.value(token)) };
  });

  const tokens = yield* Effect.forEach(prepare)(credentials);

  const issuer = `https://${teamDomain}`;

  const verify = teamDomain
    ? (keys ?? createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`)))
    : undefined;

  return Effect.fnUntraced(function* authenticate(
    headers: Readonly<Record<string, string | undefined>>
  ) {
    const presented = bearer.exec(headers.authorization ?? "")?.groups?.token;

    if (presented === undefined) {
      return null;
    }

    const actual = yield* hash(presented);
    let callerId: string | undefined;

    for (const { callerId: id, expected } of tokens) {
      if (same(actual, expected)) {
        callerId = id;
      }
    }

    if (callerId === undefined) {
      return null;
    }

    if (verify) {
      const assertion = headers["cf-access-jwt-assertion"];

      if (assertion === undefined) {
        return null;
      }

      const currentDate = DateTime.toDateUtc(yield* DateTime.now);

      const valid = yield* Effect.tryPromise({
        try: () =>
          jwtVerify(assertion, verify, {
            issuer,
            audience,
            algorithms: ["RS256"],
            requiredClaims: ["exp", "iat"],
            currentDate,
          }),
        catch: () => new InvalidCredentials(),
      }).pipe(Effect.isSuccess);

      if (!valid) {
        return null;
      }
    }

    return { callerId };
  });
});
