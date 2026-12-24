# `@rat-stack/workload-identity`

Checks who is calling from a signed OIDC token, a short-lived note signed by the platform the caller runs on. You give it an exact list of who may call. It answers with the caller or refuses. Callers no longer need a stored key.

It is a library. It opens no routes, issues no keys and stores nothing.

| Caller | Service | Signature |
| --- | --- | --- |
| A GitHub Actions run | `GithubIdentity` | `RS256` |
| A Vercel deployment | `VercelIdentity` | `RS256` |
| A person using an OAuth app, through Supabase | `SupabaseIdentity` | `RS256` or `ES256`, set for each project |

All tests use tokens signed with local keys. No token from a real GitHub, Vercel or Supabase server has been through this package yet. Supabase's OAuth server is the least proven, so run one real sign-in before you rely on it.

## Use it

```ts
import { GithubIdentity, githubKeys } from "@rat-stack/workload-identity";
import { Effect } from "effect";

const GithubIdentityLive = GithubIdentity.layer(
  {
    audience: "https://broker.example/deploy-keys",
    grants: [
      {
        caller: "shop-deploy",
        environment: "production",
        eventNames: ["push"],
        ref: "refs/heads/main",
        repositoryId: "700100200",
        repositoryOwnerId: "583231",
        workflowRef:
          "example/shop/.github/workflows/deploy.yml@refs/heads/main",
      },
    ],
  },
  githubKeys()
);

const whoCalls = (token: string) =>
  GithubIdentity.use((identity) => identity.identify(token)).pipe(
    Effect.provide(GithubIdentityLive)
  );
```

Pass the bare token, without `Bearer`. Build the key set once per process, because it caches the issuer's keys. `vercelKeys(teamSlug)` and `supabaseKeys(projectRef)` do the same job for the other two.

`caller` is your own name for the grant. You get it back when the grant matches.

## Answer the request

Every failure means no.

| Failure | Stage | Answer | Meaning |
| --- | --- | --- | --- |
| `IdentityRefused` | `token` | 401 | The token is not genuine, not current, or not meant for this service |
| `IdentityRefused` | `grant` | 403 | The token is genuine, and nobody granted this caller |
| `IssuerKeysUnavailable` | `keys` | 503 | The issuer's public keys could not be read, so nothing was decided |

Failures and spans carry a stage and a reason from a fixed list. They never carry the token, a claim or the issuer's reply. The spans are `GithubIdentity.identify`, `VercelIdentity.identify` and `SupabaseIdentity.identify`. A refusal marks its span failed and sets `identity.stage` and `identity.reason`.

## What a grant pins

Every value must match exactly. There are no wildcards. A setting that contains `*` or `?`, an unknown setting, or two grants for the same caller stops the layer with `IdentitySettingsInvalid`, which names the setting. An empty list lets nobody in.

**GitHub** pins `repositoryOwnerId`, `repositoryId`, `ref`, `workflowRef`, `environment` and `eventNames`.

- The ids are GitHub's numbers, as text. A renamed owner or repository changes `workflowRef`, so its runs are refused until you update the grant.
- `eventNames` accepts only `push` and `workflow_dispatch`.
- The audience is required. Anything under `github.com` is refused, because GitHub puts that audience in tokens by default.
- The check does not read `job_workflow_ref`. Grant only a workflow whose reusable workflows you trust.

**Vercel** pins `ownerId`, `projectId` and `environment`. Leave `environment` out and it means `production`.

- Use the ids, because names can change. Renaming the team changes the issuer, so update `teamSlug` too.
- The caller must ask for a token with your audience: `getVercelOidcToken({ audience })`. Anything under `vercel.com` is refused. Every service that receives a default token could replay it to the next one.
- Vercel documents the same claims for a build and a running function. A granted project's production build can therefore call you as well.

**Supabase** pins the account ids in `accountIds`.

- `algorithm` is required. Look at `alg` in the project's `/auth/v1/.well-known/jwks.json`. The token never chooses, and a shared secret (`HS256`) can't be configured.
- A project that still signs with the shared secret publishes no public key. It must move to a public signing key before this check can work.
- Only a token given to an OAuth app carries `client_id`. An ordinary website session is refused. The app's id comes back as `clientId`, but no list of apps is checked.
- The audience is usually `authenticated`, which names no service. A token the same person gave to another app works here too, unless the project sets its own audience.
- The issuer must be `https://<projectRef>.supabase.co/auth/v1`. Custom auth domains are not supported.
- There is no consent page, app registration or roles here.

## A stolen token works until it runs out

This package remembers nothing, so it cannot tell a second use from the first.

| Token | How long a copy works | What you can do |
| --- | --- | --- |
| GitHub | At most 10 minutes from issue | Cap uses per `runId` and `runAttempt`. A job can ask for many tokens, so counting `jti` alone is not enough |
| Vercel function | Up to 2 hours; a build token, 1 hour; a `development` token, 12 hours | Keep tokens out of logs. Make repeated calls harmless |
| Supabase | Until the project's session token expires | Take the account off the list and redeploy. Revoking the app does not end a token already issued |

## Sources

Read on 2026-12-24: [GitHub's OIDC reference](https://docs.github.com/en/actions/reference/security/oidc), [Vercel's OIDC reference](https://vercel.com/docs/oidc/reference), and Supabase's pages on [token claims](https://supabase.com/docs/guides/auth/oauth-server/token-security) and [signing keys](https://supabase.com/docs/guides/auth/signing-keys). GitHub's and Vercel's published configuration lists only `RS256`.

The GitHub check is adapted from Eric Clemmons' [effect-ci](https://github.com/ericclemmons/effect-ci/tree/81e9dbd849b4889528391e51efd3bb104be5ecf2/packages/cloudflare-oidc) (MIT). [`PROVENANCE.md`](https://github.com/joelhooks/rat-stack/blob/main/PROVENANCE.md) has the notice and what changed.

## Remove it

No other workspace depends on it. Delete `packages/workload-identity`, its entries in `AGENTS.md`, `README.md` and `PROVENANCE.md`, then run `pnpm install`.
