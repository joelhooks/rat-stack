import type { Option } from "effect";
import { Array, Context, Duration, Effect, Layer, Schema } from "effect";
import type { FetchImplementation, JWTVerifyGetKey } from "jose";

import { identifyCaller } from "./identify-caller.ts";
import type { IdentityRefused } from "./identity-refused.ts";
import type { IssuerKeysUnavailable } from "./issuer-keys-unavailable.ts";
import { issuerKeys } from "./issuer-keys.ts";
import { audienceOutside, ExactToken, settingsReader } from "./settings.ts";

const VercelGrant = Schema.Struct({
  caller: Schema.NonEmptyString,
  environment: ExactToken.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("production"))
  ),
  ownerId: ExactToken,
  projectId: ExactToken,
});

const VercelSettings = Schema.Struct({
  audience: audienceOutside("vercel.com"),
  grants: Schema.Array(VercelGrant).check(
    Schema.makeFilter(
      (grants) =>
        new Set(
          grants.map((grant) =>
            JSON.stringify([grant.ownerId, grant.projectId, grant.environment])
          )
        ).size === grants.length
    )
  ),
  teamSlug: Schema.String.check(Schema.isPattern(/^[a-z0-9_-]+$/u)),
});

const VercelClaims = Schema.Struct({
  environment: Schema.String,
  owner_id: Schema.String,
  project_id: Schema.String,
});

const decodeClaims = Schema.decodeUnknownOption(VercelClaims);

const readSettings = settingsReader("vercel", VercelSettings);

export interface VercelProject {
  readonly caller: string;
  readonly environment: string;
  readonly ownerId: string;
  readonly projectId: string;
}

export const authorizeVercel = (
  claims: typeof VercelClaims.Type,
  grants: (typeof VercelSettings.Type)["grants"]
): Option.Option<VercelProject> =>
  Array.findFirst(
    grants,
    (grant) =>
      grant.ownerId === claims.owner_id &&
      grant.projectId === claims.project_id &&
      grant.environment === claims.environment
  );

export const vercelIssuer = (teamSlug: string) =>
  `https://oidc.vercel.com/${teamSlug}`;

const make = Effect.fnUntraced(function* make(
  settings: typeof VercelSettings.Encoded,
  keys: JWTVerifyGetKey
) {
  const { audience, grants, teamSlug } = yield* readSettings(settings);

  const check = {
    authorize: (claims: typeof VercelClaims.Type) =>
      authorizeVercel(claims, grants),
    keys,
    profile: {
      algorithm: "RS256",
      audience,
      decodeClaims,
      issuer: vercelIssuer(teamSlug),
      maxAge: Duration.infinity,
      requiredTimes: ["exp", "iat", "nbf"],
    },
  } as const;

  return {
    identify: Effect.fn("VercelIdentity.identify")(function* identify(
      token: string
    ) {
      return yield* identifyCaller(check, token);
    }),
  };
});

export class VercelIdentity extends Context.Service<
  VercelIdentity,
  {
    readonly identify: (
      token: string
    ) => Effect.Effect<VercelProject, IdentityRefused | IssuerKeysUnavailable>;
  }
>()("@rat-stack/workload-identity/vercel/VercelIdentity") {
  static layer(settings: typeof VercelSettings.Encoded, keys: JWTVerifyGetKey) {
    return Layer.effect(this, make(settings, keys));
  }
}

export const vercelKeys = (teamSlug: string, fetchKeys?: FetchImplementation) =>
  issuerKeys(`${vercelIssuer(teamSlug)}/.well-known/jwks`, fetchKeys);
