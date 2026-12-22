# Tarpit cartridge

`@rat-stack/tarpit` answers scanners and AI agents that probe a site for leaked secrets. It serves small synthetic decoys, plants a traceable canary in some of them, and records when a canary comes back. Every reply is capped at 8,192 bytes.

Rat-stack mounts it on `ratstack.sh` in the `observe` stage, through `apps/site/src/tarpit.ts`. It imports no other `@rat-stack` package, so a project outside this repo can take it alone. The core needs only `effect`. The `./cloudflare` entry also needs `alchemy` and `@alchemy.run/cloudflare`.

## What it answers

The tarpit answers these exact paths and methods. Every other request reaches the host unchanged.

| Path | Method | Reply |
| --- | --- | --- |
| `/.git/HEAD`, `/.git/logs/HEAD`, `/.git/refs/heads/main` | GET | Git text without a canary |
| `/.git/config` | GET | A remote with an `rly-` canary |
| `/.env`, `/.env.local`, `/.env.production` | GET | Settings with an `ops-` canary |
| `/terraform.tfstate` | GET | State with an `stt-` canary |
| `/v1/sys/seal-status` | GET | A sealed vault |
| `/v1/sys/unseal` | POST, PUT | The game, in the `game` stage only |
| `/internal/archive` | GET | A maze five links deep, with an `ops-` canary at each dead end |
| `/mcp` | POST | A one-tool MCP server. Off unless you list it in `decoys` |

Every host name in a decoy is under `example.invalid`.

Pick a stage:

- **`observe`** records each probe and answers 404.
- **`decoys`** serves everything except the game.
- **`game`** also opens `/v1/sys/unseal`.

Start with `observe`. Read a day of hits before you serve decoys.

## Mount it on a Cloudflare Worker

Wrap the Worker's `fetch` last, so nothing else sees a decoy request.

```ts
import { tarpit } from "@rat-stack/tarpit/cloudflare";
import { Effect } from "effect";

const protect =
  yield *
  tarpit({
    routes: { exact: ["/", "/about"], prefixes: ["/docs/", "/api/"] },
    stage: "observe",
  }).pipe(Effect.orDie);

return { fetch: protect(app.fetch) };
```

List every route the host serves in `routes`. Exact routes and prefixes are literal text, not patterns. If a decoy covers one, the mount fails with `DecoyCollision` and names every clash, so the deploy stops. A `/` prefix covers everything and is always refused. If the host really serves `/v1/`, leave those decoys out with `decoys`.

The adapter declares two resources on the host's Stack: a random HMAC key (`TarpitHmacKey`) and a D1 ledger (`TarpitLedger`). It also adds a daily cron trigger to the host Worker, which deletes hits older than 30 days. In rat-stack, the deploy driver lists four creates: the key, the ledger, and the Worker's new D1 and cron bindings. `defineTarpitWorker({ main: import.meta.url, stage })` builds a separate Worker that serves only decoys, for use behind specific zone routes.

## Mount it on Vercel

`vercelRewrites({ decoys, destination })` returns one exact rewrite per decoy as a `Result`. It refuses `/.well-known` and any path that is not a listed decoy.

`vercelHandler({ key, sink, budget, stage })` returns a `(request) => Promise<Response>` function for the destination. Load the key with `CanaryHmacKey.config`, which reads `TARPIT_HMAC_KEY` as at least 32 random bytes in hex. There is no default key. Pass Vercel's `waitUntil` to settle hits after the reply. Without it, the reply waits for the ledger write. The handler never sleeps or delays on purpose, because you pay for that time.

A forwarded client address is **untrusted**: anyone who can reach the function directly can write `x-forwarded-for`. Hits carry `addressTrust: "untrusted"` unless `trustedProxyHeader` matches a secret that your proxy adds. Any forwarded address inside a crawler range skips the decoy, even when it is untrusted. A visitor who fakes one only gets a 404.

## Limits

- **The daily cap is soft.** Each isolate stops serving at 5,000 settled hits per UTC day or 20 unsettled writes. An isolate learns the shared count only from its own writes. The total can pass 5,000 by up to 20 hits per isolate. The cap limits cost. It is not an exact quota.
- **A dead ledger closes the tarpit.** After 20 failed writes an isolate answers 404 until the next UTC day. The host is unaffected.
- **One alarm per day.** The write that reaches the daily limit claims the alarm in the same D1 batch, and `onAlarm` runs once. A failed `onAlarm` is logged and not retried.
- **Closed and crawler replies are not recorded.**
- **Request bodies** are read up to 4 KB and 16 chunks, on POST and PUT decoys only. At most four returned canaries are checked.
- **The game cannot be won.** It asks for 201 lines, and 500 moves of four cells can fill at most 200. It closes at move 500.

## Crawlers

`CrawlerVerifier` compares the client address with bundled Googlebot and Bingbot ranges. It makes no network call and ignores the user agent. A match gets a plain 404. The ranges carry the date they were last checked. The daily cron logs a warning once they are more than 14 days old. Refresh them from the two URLs in `crawlerRangeSources`.

Decoy replies also send `X-Robots-Tag: noindex, nofollow`.

## Canaries

A canary looks like `ops-xxxxx-xxxxx-xxxxx-xxxxx`. Its 20 symbols hold a 45-bit MAC and an encrypted version, kind, day and 30-bit nonce. The format never copies a real provider's key, so nobody's incident process starts because of one.

Bodies that carry a canary also contain the fixed text `relay-ring-tp1`. Add that text to your own secret scanner's allowlist.

When a visitor sends a canary to a decoy path in `Authorization`, `X-Vault-Token` or the body, the ledger stores its kind, day and nonce. It never stores the token.

## Personal data

A hit stores no address, user agent, header, query or body. It stores a **pseudonymous hash of the client address**, which is still personal data. IPv6 addresses are cut to their /64 network first.

- **`DailyVisitorSalt.randomDaily` (default)** draws a random salt per isolate per UTC day, keeps it in memory only and overwrites it when the next day's first hit arrives. After that nobody can recompute the hash, even with the HMAC key. Two isolates give one visitor two hashes, so visitor counts run high.
- **`DailyVisitorSalt.keyDerived`** depends only on the HMAC key and the day. Counts match across isolates. Anyone who holds the key can test every IPv4 address against a stored hash, so treat those rows as recoverable addresses. The `visitor_salt` column records which mode wrote each row.
- A host can inject its own `DailyVisitorSalt`. Draw it at random and destroy it daily. Do not derive it from the HMAC key.

**Allow 60 days for deletion.** The cron deletes hits after 30 days. D1 Time Travel can restore a deleted row for up to 30 more days on a paid plan. Purging the table does not clear Time Travel.

The host's own request logs and traces are separate and may record addresses. This package does not change them.

## Conformance

`./vectors/tarpit.v1.json` holds 58 synthetic cases with a public test key, a fixed nonce and fixed clocks. Pass them and your adapter to `runTarpitVectors` from `./conformance`. The expected tokens came from a separate Python implementation of the format.

## Remove the cartridge

- **Disabled**: keep the package installed and import `tarpit` from `@rat-stack/tarpit/off` in the seam. It returns the host's own app, declares nothing and reads nothing. The next deploy deletes the key, the ledger and the cron.
- **Removed**: replace the seam with the block below, remove the dependency and delete `packages/tarpit`. In rat-stack the seam is `apps/site/src/tarpit.ts` and the dependency is in `apps/site/package.json`. Delete `apps/site/test/tarpit.test.ts`, `apps/site/test/tarpit-runtime.test.ts` and `apps/site/test/fixtures/tarpit-worker.ts`. Also remove its entries from `scripts/cartridge-seams.ts`, `scripts/oxlint-plugin-boundaries.ts`, `packages/core/test/boundaries-rule.test.ts`, `scripts/turbo-inputs-source.ts`, `turbo.json`, `tools/oxlint/landmines/baseline.json` and `SPEC.md`, and lower the vector counts in `packages/core/test/spec-ledger.test.ts` and `apps/site/test/worker-runtime-init.test.ts`. On Vercel, delete the rewrites and the function.
- **Destroyed**: deploying without the declaration destroys the D1 ledger and the HMAC key. Nothing is retained. Planted canaries can no longer be recognized. Deleted rows stay in D1 Time Travel as described above. Export the hits first if you need them.

```ts
import { Effect } from "effect";

interface TarpitOptions {
  readonly routes: {
    readonly exact: readonly string[];
    readonly prefixes: readonly string[];
  };
  readonly stage: "decoys" | "game" | "observe";
}

export const tarpit = (_options: TarpitOptions) =>
  Effect.succeed(<App>(app: App) => app);

export const siteTarpit = tarpit({
  routes: { exact: [], prefixes: [] },
  stage: "observe",
});
```

`siteTarpit` is the name rat-stack's Worker imports. Leave it out in other hosts.

The [removal test](./test/removal.test.ts) runs this block in a disposable host. It checks that the host's own pages are unchanged and that no decoy answers. The [site removal suite](../../apps/site/test/cartridge-removal.test.ts) puts the same block in rat-stack's seam and runs the site and CLI without the package.
