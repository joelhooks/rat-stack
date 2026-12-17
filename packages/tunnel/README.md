# Cloudflare Tunnel cartridge

`@rat-stack/tunnel` puts one loopback HTTP origin behind a proxied Cloudflare hostname. `tunnelDomain` declares the remotely managed tunnel, its ingress, one host-specific Cache Rule, and the CNAME. The caller chooses the resource ID prefix and owns the Stack. Rat-stack itself does not declare a tunnel. A production adopter runs this pattern for a private API behind a public hostname.

## Add it to a Stack

Provide `tunnelProviders.pipe(Layer.provideMerge(Cloudflare.providers()))` in the Stack's `providers` option. Add the declaration to the Stack's Effect:

```ts
import { tunnelDomain } from "@rat-stack/tunnel";

const app =
  yield *
  tunnelDomain("App", "example.com", {
    hostname: "app.example.com",
    origin: "http://127.0.0.1:8080",
    path: "^/v1/",
    blockedPaths: ["^/v1/internal"],
    publishHealth: true,
    noStore: true,
  });
```

Ingress tries the blocked prefixes first, then the optional exact `/health`, then the allowed prefix. The last rule returns 404 for everything else. The origin must handle authentication and method checks, including returning 404 for methods other than GET on `/health`. Ingress matches raw paths. Normalize paths at the origin before routing or authorization; a prefix block at the edge is not an authorization boundary.

The deploy profile needs Cloudflare **Tunnel Write** and **Cache Settings Write** for the chosen account and zone, plus **DNS Write** for the CNAME and zone lookup access. Set `noStore: true` only with **Transform Rules Write** on the same zone. Omit it to leave the response phase alone. From your Stack's directory, use its Alchemy profile and stage to review the scoped plan:

```sh
pnpm exec alchemy plan --stage prod --include AppDns --detailed
```

`--include AppDns` selects that record and its dependencies: `AppTunnel`, `AppIngress`, `AppCache`, and, when enabled, `AppNoStore`. Use the full FQN if the logical ID is not unique. Review those resources and refuse unrelated changes. The cache provider adds or edits one rule by reference rather than replacing the whole zone phase. Keep the bypass after any overlapping cache rules; a later matching rule can override it. Do not let another provider manage the whole phase with a full-list write.

## Keep the connector token out of state

Alchemy's built-in tunnel provider fetches the connector token and stores it as a state attribute. This cartridge does not request the token. Its tunnel state carries only the account ID, tunnel ID, and tunnel name.

Fetch the token once, out of band, and put it in the connector host's secret store. Use the host's secret delivery to materialize a root-owned `0640` token file readable by a group dedicated to the unprivileged `cloudflared` service user. Run the connector under the OS service manager using `--token-file`. Do not pass the token on the command line or put it in Stack outputs, env files, logs, or the repository. Keep the previous working service unit and connector configuration available for rollback. Restore the unit through the service manager and verify the connector and hostname. If a connector token leaks, rotate it; do not roll back to it.

## Verify the edge

Cloudflare's extension-based caching can make images cacheable even when requests carry Authorization. Set the host-scoped `cache: false` rule and have the origin send `Cache-Control: private, no-store` on every response, including 401, 404, and 429. Tunnel-generated 404s do not reach the origin and do not carry its headers. With `noStore: true`, a Response Header Transform Rule sets `Cache-Control: private, no-store` for the exact hostname, regardless of path or status. This does not replace the Cache Rule. Verify both on the public hostname.

```sh
node packages/tunnel/scripts/probe.ts https://app.example.com --health
```

Omit `--health` if it is not published. The smoke test makes unauthenticated GETs to `/`, `/v1`, and optionally `/health`. The 404s must report `CF-Cache-Status: DYNAMIC` or `BYPASS`. The probe warns if those uncached 404s lack `private, no-store`. Published health must return 200 with both directives. The probe does not follow redirects, print bodies, or accept credentials. It does not prove origin authorization or normalization.

With the transform enabled, require PASS on every request, including edge 404s. A WARN still means a missing header. For an origin that refuses pairing under `/v1`, add `--pair-path /v1` to exercise those paths too.

## Remove it

1. Prepare and review the removal plan. Withdraw the proxied DNS record first so the hostname stops pointing at the tunnel before removing the bypass or ingress.
2. Stop and disable the connector service. Remove its token from the host's secret delivery and revoke or retire the token with the tunnel.
3. Remove the declaration from the Stack. Review the plan in the same stage; only this cartridge's resources should disappear. Each rule provider deletes only its own rule and leaves the shared phase and other rules intact. Remove the provider Layer and the package dependency after Alchemy has removed the resources and no Stack uses them.
