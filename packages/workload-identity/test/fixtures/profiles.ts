import { Effect } from "effect";
import type { JWTPayload, JWTVerifyGetKey } from "jose";

import {
  GithubIdentity,
  SupabaseIdentity,
  VercelIdentity,
} from "../../src/index.ts";
import type {
  IdentityRefused,
  IssuerKeysUnavailable,
} from "../../src/index.ts";
import { publishedKeys } from "./issuer.ts";
import type { SigningAlgorithm } from "./issuer.ts";

export const nowSeconds = 1_800_000_000;

const times = {
  exp: nowSeconds + 300,
  iat: nowSeconds - 60,
  nbf: nowSeconds - 60,
};

export const githubSettings = {
  audience: "https://broker.example/deploy-keys",
  grants: [
    {
      caller: "example-deploy",
      environment: "live site",
      eventNames: ["push", "workflow_dispatch"],
      ref: "refs/heads/trunk",
      repositoryId: "700100200",
      repositoryOwnerId: "583231",
      workflowRef: "example/shop/.github/workflows/deploy.yml@refs/heads/trunk",
    },
  ],
} as const;

export const vercelSettings = {
  audience: "https://mail.example/api",
  grants: [
    {
      caller: "agent-hub",
      ownerId: "team_synthetic0owner",
      projectId: "prj_synthetic0project",
    },
  ],
  teamSlug: "synthetic-team",
} as const;

export const supabaseSettings = {
  accountIds: ["0b5e6c1a-7a1e-4f0c-9d57-2f0f6f1f5a11"],
  algorithm: "ES256",
  audience: "authenticated",
  clientIds: ["9a8b7c6d-5e4f-4a2b-8c0d-9e8f7a6b5c4d"],
  projectRef: "syntheticprojectref",
} as const;

export interface ProfileCase {
  readonly algorithm: SigningAlgorithm;
  readonly caller: Readonly<Record<string, string>>;
  readonly claims: JWTPayload;
  readonly identify: (
    token: string,
    keys?: JWTVerifyGetKey
  ) => Effect.Effect<
    Readonly<Record<string, string>>,
    IdentityRefused | IssuerKeysUnavailable
  >;
  readonly name: string;
  readonly required: readonly string[];
  readonly span: string;
}

const supabaseCase = (algorithm: SigningAlgorithm): ProfileCase => ({
  algorithm,
  caller: {
    accountId: "0b5e6c1a-7a1e-4f0c-9d57-2f0f6f1f5a11",
    clientId: "9a8b7c6d-5e4f-4a2b-8c0d-9e8f7a6b5c4d",
  },
  claims: {
    aud: "authenticated",
    client_id: "9a8b7c6d-5e4f-4a2b-8c0d-9e8f7a6b5c4d",
    email: "synthetic-person@example.com",
    exp: times.exp,
    iat: times.iat,
    iss: "https://syntheticprojectref.supabase.co/auth/v1",
    role: "authenticated",
    session_id: "5d1b7e0a-3b7c-4b52-8a44-0a7f4d1c9e22",
    sub: "0b5e6c1a-7a1e-4f0c-9d57-2f0f6f1f5a11",
  },
  identify: (token, keys = publishedKeys) =>
    SupabaseIdentity.use((identity) => identity.identify(token)).pipe(
      Effect.map((account) => ({ ...account })),
      Effect.provide(
        SupabaseIdentity.layer({ ...supabaseSettings, algorithm }, keys)
      ),
      Effect.catchTag("IdentitySettingsInvalid", Effect.die)
    ),
  name: `supabase ${algorithm}`,
  required: ["aud", "client_id", "exp", "iat", "iss", "sub"],
  span: "SupabaseIdentity.identify",
});

export const github: ProfileCase = {
  algorithm: "RS256",
  caller: {
    caller: "example-deploy",
    jobWorkflowRef:
      "example/shop/.github/workflows/deploy.yml@refs/heads/trunk",
    jti: "synthetic-token-id",
    runAttempt: "2",
    runId: "9100200300",
    sha: "3f1c9a7e5b2d4f6081a3c5e7092b4d6f8a1c3e50",
  },
  claims: {
    ...times,
    actor: "synthetic-actor",
    aud: "https://broker.example/deploy-keys",
    environment: "live site",
    event_name: "push",
    iss: "https://token.actions.githubusercontent.com",
    job_workflow_ref:
      "example/shop/.github/workflows/deploy.yml@refs/heads/trunk",
    jti: "synthetic-token-id",
    ref: "refs/heads/trunk",
    repository: "example/shop",
    repository_id: "700100200",
    repository_owner_id: "583231",
    run_attempt: "2",
    run_id: "9100200300",
    sha: "3f1c9a7e5b2d4f6081a3c5e7092b4d6f8a1c3e50",
    sub: "repo:example/shop:environment:live site",
    workflow_ref: "example/shop/.github/workflows/deploy.yml@refs/heads/trunk",
  },
  identify: (token, keys = publishedKeys) =>
    GithubIdentity.use((identity) => identity.identify(token)).pipe(
      Effect.map((run) => ({ ...run })),
      Effect.provide(GithubIdentity.layer(githubSettings, keys)),
      Effect.catchTag("IdentitySettingsInvalid", Effect.die)
    ),
  name: "github",
  required: [
    "aud",
    "environment",
    "event_name",
    "exp",
    "iat",
    "iss",
    "jti",
    "nbf",
    "ref",
    "repository_id",
    "repository_owner_id",
    "run_attempt",
    "run_id",
    "sha",
    "workflow_ref",
  ],
  span: "GithubIdentity.identify",
};

export const vercel: ProfileCase = {
  algorithm: "RS256",
  caller: {
    caller: "agent-hub",
    environment: "production",
    ownerId: "team_synthetic0owner",
    projectId: "prj_synthetic0project",
  },
  claims: {
    ...times,
    aud: "https://mail.example/api",
    deployment_id: "dpl_synthetic0deployment",
    environment: "production",
    iss: "https://oidc.vercel.com/synthetic-team",
    owner: "synthetic-team",
    owner_id: "team_synthetic0owner",
    project: "synthetic-hub",
    project_id: "prj_synthetic0project",
    sub: "owner:synthetic-team:project:synthetic-hub:environment:production",
  },
  identify: (token, keys = publishedKeys) =>
    VercelIdentity.use((identity) => identity.identify(token)).pipe(
      Effect.map((project) => ({ ...project })),
      Effect.provide(VercelIdentity.layer(vercelSettings, keys)),
      Effect.catchTag("IdentitySettingsInvalid", Effect.die)
    ),
  name: "vercel",
  required: [
    "aud",
    "environment",
    "exp",
    "iat",
    "iss",
    "nbf",
    "owner_id",
    "project_id",
  ],
  span: "VercelIdentity.identify",
};

export const supabaseElliptic = supabaseCase("ES256");

export const supabaseRsa = supabaseCase("RS256");

export const profiles = [github, vercel, supabaseElliptic, supabaseRsa];
