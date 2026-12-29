import {
  Array,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Schema,
} from "effect";
import type { FetchImplementation, JWTVerifyGetKey } from "jose";

import { identifyCaller } from "./identify-caller.ts";
import type { IdentityRefused } from "./identity-refused.ts";
import type { IssuerKeysUnavailable } from "./issuer-keys-unavailable.ts";
import { issuerKeys } from "./issuer-keys.ts";
import {
  audienceOutside,
  ExactName,
  NumericId,
  settingsReader,
} from "./settings.ts";

export const githubIssuer = "https://token.actions.githubusercontent.com";

const GithubGrant = Schema.Struct({
  caller: Schema.NonEmptyString,
  environment: ExactName,
  eventNames: Schema.NonEmptyArray(
    Schema.Literals(["push", "workflow_dispatch"])
  ),
  jobWorkflowRef: Schema.optionalKey(
    Schema.String.check(
      Schema.isPattern(
        /^[^\s*?/@]+\/[^\s*?/@]+\/\.github\/workflows\/[^*?/@]+\.ya?ml@[^\s*?]+$/u
      )
    )
  ),
  ref: Schema.String.check(
    Schema.isPattern(/^refs\/(?:heads|tags)\/[^\s*?]+$/u)
  ),
  repositoryId: NumericId,
  repositoryOwnerId: NumericId,
  workflowRef: Schema.String.check(
    Schema.isPattern(
      /^[^\s*?/@]+\/[^\s*?/@]+\/\.github\/workflows\/[^*?/@]+\.ya?ml@refs\/(?:heads|tags)\/[^\s*?]+$/u
    )
  ),
});

const GithubSettings = Schema.Struct({
  audience: audienceOutside("github.com"),
  grants: Schema.Array(GithubGrant).check(
    Schema.makeFilter(
      (grants) =>
        new Set(
          grants.map((grant) =>
            JSON.stringify([
              grant.repositoryOwnerId,
              grant.repositoryId,
              grant.ref,
              grant.workflowRef,
              grant.jobWorkflowRef ?? grant.workflowRef,
              grant.environment,
            ])
          )
        ).size === grants.length
    )
  ),
});

const GithubClaims = Schema.Struct({
  environment: Schema.String,
  event_name: Schema.String,
  job_workflow_ref: Schema.optionalKey(Schema.String),
  jti: Schema.NonEmptyString,
  ref: Schema.String,
  repository_id: NumericId,
  repository_owner_id: NumericId,
  run_attempt: NumericId,
  run_id: NumericId,
  sha: Schema.NonEmptyString,
  workflow_ref: Schema.String,
});

const decodeClaims = Schema.decodeUnknownOption(GithubClaims);

const readSettings = settingsReader("github", GithubSettings);

export interface GithubRun {
  readonly caller: string;
  readonly jobWorkflowRef?: string;
  readonly jti: string;
  readonly runAttempt: string;
  readonly runId: string;
  readonly sha: string;
}

const runsGrantedJob = (
  claims: typeof GithubClaims.Type,
  grant: typeof GithubGrant.Type
) =>
  claims.job_workflow_ref === grant.jobWorkflowRef ||
  (grant.jobWorkflowRef === undefined &&
    claims.job_workflow_ref === grant.workflowRef);

export const authorizeGithub = (
  claims: typeof GithubClaims.Type,
  grants: (typeof GithubSettings.Type)["grants"]
): Option.Option<GithubRun> =>
  Array.findFirst(
    grants,
    (grant) =>
      grant.repositoryOwnerId === claims.repository_owner_id &&
      grant.repositoryId === claims.repository_id &&
      grant.ref === claims.ref &&
      grant.workflowRef === claims.workflow_ref &&
      runsGrantedJob(claims, grant) &&
      grant.environment === claims.environment &&
      grant.eventNames.some((name) => name === claims.event_name)
  ).pipe(
    Option.map(({ caller }) => {
      const run = {
        caller,
        jti: claims.jti,
        runAttempt: claims.run_attempt,
        runId: claims.run_id,
        sha: claims.sha,
      };

      return claims.job_workflow_ref === undefined
        ? run
        : { ...run, jobWorkflowRef: claims.job_workflow_ref };
    })
  );

const make = Effect.fnUntraced(function* make(
  settings: typeof GithubSettings.Encoded,
  keys: JWTVerifyGetKey
) {
  const { audience, grants } = yield* readSettings(settings);

  const check = {
    authorize: (claims: typeof GithubClaims.Type) =>
      authorizeGithub(claims, grants),
    keys,
    profile: {
      algorithm: "RS256",
      audience,
      decodeClaims,
      issuer: githubIssuer,
      maxAge: Duration.minutes(10),
      requiredTimes: ["exp", "iat", "nbf"],
    },
  } as const;

  return {
    identify: Effect.fn("GithubIdentity.identify")(function* identify(
      token: string
    ) {
      return yield* identifyCaller(check, token);
    }),
  };
});

export class GithubIdentity extends Context.Service<
  GithubIdentity,
  {
    readonly identify: (
      token: string
    ) => Effect.Effect<GithubRun, IdentityRefused | IssuerKeysUnavailable>;
  }
>()("@rat-stack/workload-identity/github/GithubIdentity") {
  static layer(settings: typeof GithubSettings.Encoded, keys: JWTVerifyGetKey) {
    return Layer.effect(this, make(settings, keys));
  }
}

export const githubKeys = (fetchKeys?: FetchImplementation) =>
  issuerKeys(`${githubIssuer}/.well-known/jwks`, fetchKeys);
