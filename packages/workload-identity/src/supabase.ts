import { Context, Duration, Effect, Layer, Option, Schema } from "effect";
import type { FetchImplementation, JWTVerifyGetKey } from "jose";

import { identifyCaller } from "./identify-caller.ts";
import type { IdentityRefused } from "./identity-refused.ts";
import type { IssuerKeysUnavailable } from "./issuer-keys-unavailable.ts";
import { issuerKeys } from "./issuer-keys.ts";
import { ExactToken, settingsReader } from "./settings.ts";

const SupabaseSettings = Schema.Struct({
  accountIds: Schema.Array(
    Schema.String.check(
      Schema.isPattern(
        /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/u
      )
    )
  ),
  algorithm: Schema.Literals(["ES256", "RS256"]),
  audience: ExactToken,
  clientIds: Schema.NonEmptyArray(ExactToken),
  projectRef: Schema.String.check(Schema.isPattern(/^[a-z0-9]+$/u)),
});

const SupabaseClaims = Schema.Struct({
  client_id: Schema.NonEmptyString,
  sub: Schema.String,
});

const decodeClaims = Schema.decodeUnknownOption(SupabaseClaims);

const readSettings = settingsReader("supabase", SupabaseSettings);

export interface SupabaseAccount {
  readonly accountId: string;
  readonly clientId: string;
}

export const authorizeSupabase = (
  claims: typeof SupabaseClaims.Type,
  {
    accountIds,
    clientIds,
  }: Pick<typeof SupabaseSettings.Type, "accountIds" | "clientIds">
): Option.Option<SupabaseAccount> =>
  accountIds.includes(claims.sub) && clientIds.includes(claims.client_id)
    ? Option.some({ accountId: claims.sub, clientId: claims.client_id })
    : Option.none();

export const supabaseIssuer = (projectRef: string) =>
  `https://${projectRef}.supabase.co/auth/v1`;

const make = Effect.fnUntraced(function* make(
  settings: typeof SupabaseSettings.Encoded,
  keys: JWTVerifyGetKey
) {
  const { accountIds, algorithm, audience, clientIds, projectRef } =
    yield* readSettings(settings);

  const check = {
    authorize: (claims: typeof SupabaseClaims.Type) =>
      authorizeSupabase(claims, { accountIds, clientIds }),
    keys,
    profile: {
      algorithm,
      audience,
      decodeClaims,
      issuer: supabaseIssuer(projectRef),
      maxAge: Duration.infinity,
      requiredTimes: ["exp", "iat"],
    },
  } as const;

  return {
    identify: Effect.fn("SupabaseIdentity.identify")(function* identify(
      token: string
    ) {
      return yield* identifyCaller(check, token);
    }),
  };
});

export class SupabaseIdentity extends Context.Service<
  SupabaseIdentity,
  {
    readonly identify: (
      token: string
    ) => Effect.Effect<
      SupabaseAccount,
      IdentityRefused | IssuerKeysUnavailable
    >;
  }
>()("@rat-stack/workload-identity/supabase/SupabaseIdentity") {
  static layer(
    settings: typeof SupabaseSettings.Encoded,
    keys: JWTVerifyGetKey
  ) {
    return Layer.effect(this, make(settings, keys));
  }
}

export const supabaseKeys = (
  projectRef: string,
  fetchKeys?: FetchImplementation
) =>
  issuerKeys(`${supabaseIssuer(projectRef)}/.well-known/jwks.json`, fetchKeys);
