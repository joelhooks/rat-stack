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

`caller` is your own name for the grant. You get it back when the grant matches. A GitHub run also comes back with `runId`, `runAttempt`, `jti`, the commit in `sha`, and `jobWorkflowRef` when the token has it, so you can log what code ran.

**A flood of made-up tokens doesn't reach the issuer.** Anyone can send a token that names a key nobody published, and checking it means asking for the keys again. So:

- Keys are read again after 10 minutes, or when a token names one we don't have. Never more than once every 30 seconds, counted from when a fetch starts, also when it fails. The next two points have the exceptions.
- While a fetch runs, everyone who needs it waits for that one. It gives up after 4 seconds. With no outcome after 5 seconds it counts as abandoned, because its caller may have hung up, and the next caller starts a new one. So strangers who keep hanging up can cause one every 5 seconds. If an abandoned fetch still ends, its result is ignored.
- **If the issuer is down, the keys we hold keep working for an hour** from when they were read. A key that is withdrawn during such an outage works until then too.
- Without usable keys, we try again 5 seconds after a fetch failed, and answer `IssuerKeysUnavailable` in between.
- A brand-new signing key can be refused as `unknown-key` for up to 30 seconds.

Each process counts for itself. On Cloudflare that's each isolate.

Make the audience this service's own URL. If another service accepts the same audience, it can send a token it receives on to you.

## Answer the request

Every failure means no.

| Failure | Stage | Answer | Meaning |
| --- | --- | --- | --- |
| `IdentityRefused` | `token` | 401 | The token is not genuine, not current, or not meant for this service |
| `IdentityRefused` | `grant` | 403 | The token is genuine, and nobody granted this caller |
| `IssuerKeysUnavailable` | `keys` | 503 | The issuer's public keys could not be read, so nothing was decided |

Failures and spans carry a stage and a reason from a fixed list. They never carry the token, a claim or the issuer's reply. Log the reason, but don't send it to the caller: it tells a stranger which check to work on next. The spans are `GithubIdentity.identify`, `VercelIdentity.identify` and `SupabaseIdentity.identify`. A refusal marks its span failed and sets `identity.stage` and `identity.reason`.

Clocks may differ by 5 seconds. A token that starts or was issued up to 5 seconds from now passes, and so does one that expired less than 5 seconds ago.

## What a grant pins

Every value must match exactly. There are no wildcards. A setting that contains `*` or `?`, an unknown setting, or two grants for the same caller stops the layer with `IdentitySettingsInvalid`, which names the setting. An empty list lets nobody in.

**GitHub** pins `repositoryOwnerId`, `repositoryId`, `ref`, `workflowRef`, `environment` and `eventNames`, plus `jobWorkflowRef` for a reusable workflow.

- The ids are GitHub's numbers, as text. A renamed owner or repository changes `workflowRef`, so its runs are refused until you update the grant.
- `eventNames` accepts only `push` and `workflow_dispatch`.
- The audience is required. Anything under `github.com` is refused, because GitHub puts that audience in tokens by default.
- A job that runs a reusable workflow, a workflow file called by another one, is refused unless the grant names that file in `jobWorkflowRef`. With `jobWorkflowRef` set, only that job passes. Copy the value from the token's `job_workflow_ref`. It ends in whatever GitHub reports, such as `@refs/heads/main` or `@` and a commit. A commit can't be moved to other code later.
- `environment` protects you only if its settings in GitHub limit which branches can use it.
- Every step in a job with `id-token: write` can ask for a token, including third-party actions. Keep that job small.

**Vercel** pins `ownerId`, `projectId` and `environment`. Leave `environment` out and it means `production`.

- Use the ids, because names can change. Renaming the team changes the issuer, so update `teamSlug` too.
- The caller must ask for a token with your audience: `getVercelOidcToken({ audience })`. Anything under `vercel.com` is refused.
- Never send Vercel's default token to another service. In `@vercel/oidc` 6.0.8, the swap for a token with a new audience sends nothing else to prove who is asking. So whoever holds the default token can probably swap it for one with your audience. We have not tried it.
- A grant trusts everyone who can deploy the project to production, plus everything its build installs.
- Vercel documents the same claims for a build and a running function. A granted project's production build can therefore call you as well.

**Supabase** pins the account ids in `accountIds` and the OAuth apps in `clientIds`.

- `algorithm` is required. Look at `alg` in the project's `/auth/v1/.well-known/jwks.json`. The token never chooses, and a shared secret (`HS256`) can't be configured.
- A project that still signs with the shared secret publishes no public key. It must move to a public signing key before this check can work.
- Only a token given to an OAuth app carries `client_id`. An ordinary website session is refused, and so is a token from an app that isn't in `clientIds`. The app's id comes back as `clientId`.
- The audience is usually `authenticated`, which names no service, so `clientIds` is what keeps other apps out. A listed app's token also works at every other service that lists the app. Set the project's own audience if you can.
- The issuer must be `https://<projectRef>.supabase.co/auth/v1`. Custom auth domains are not supported.
- There is no consent page, app registration or roles here.

## A stolen token works until it runs out

This package remembers nothing, so it cannot tell a second use from the first.

| Token | How long a copy works | What you can do |
| --- | --- | --- |
| GitHub | At most 10 minutes from issue, or its own expiry if that is sooner | Cap uses per `runId` and `runAttempt`. A job can ask for many tokens, so counting `jti` alone is not enough |
| Vercel function | Up to 2 hours; a build token, 1 hour; a `development` token, 12 hours | Keep tokens out of logs. Make repeated calls harmless |
| Supabase | Until the project's session token expires | Take the account off the list and redeploy. Revoking the app does not end a token already issued |

## Sources

Read on 2026-12-24: [GitHub's OIDC reference](https://docs.github.com/en/actions/reference/security/oidc) and its page on [reusable workflows](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-with-reusable-workflows), [Vercel's OIDC reference](https://vercel.com/docs/oidc/reference), and Supabase's pages on [token claims](https://supabase.com/docs/guides/auth/oauth-server/token-security) and [signing keys](https://supabase.com/docs/guides/auth/signing-keys). GitHub's and Vercel's published configuration lists only `RS256`.

The GitHub check is adapted from Eric Clemmons' [effect-ci](https://github.com/ericclemmons/effect-ci/tree/81e9dbd849b4889528391e51efd3bb104be5ecf2/packages/cloudflare-oidc) (MIT). [`PROVENANCE.md`](https://github.com/joelhooks/rat-stack/blob/main/PROVENANCE.md) has the notice and what changed.

## Remove it

No other workspace depends on it. Delete `packages/workload-identity`, its entries in `AGENTS.md`, `README.md` and `PROVENANCE.md`, then run `pnpm install`.
