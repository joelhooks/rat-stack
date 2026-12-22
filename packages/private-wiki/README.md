# Private Wiki cartridge

`@rat-stack/private-wiki` serves and queries structured SKOS + atomic-claim + source-cited private LLM wikis. It owns:

- **Boundary decoding** for generated `data/*.jsonl` (`pages`, `lessons`, `concepts`, `claims`, `stories`, `edges`, `quotes`), `taxonomy/concepts.json`, `scripts/aliases.json`, `llms.txt`, `llms-full.txt`, and page markdown bodies. Malformed rows are skipped and counted in `/healthz` rather than crashing the reader.
- **Static & dynamic reader routes** (`/`, `/wiki/<id>`, `/wiki/<id>.md`, `/wiki/<id>.json`, `/index.json`, `/browse/<type>`, `/taxonomy`, `/graph`, `/search?q=`, `/search-index.json`, `/llms.txt`, `/llms-full.txt`, `/healthz`, `/assets/reader.css`) with retired-slug `301` redirects, deterministic concept graph layout, SKOS hierarchy rendering, and `noindex, nofollow` + `private` headers on every response.
- **Composable access gate (`AccessGate`)** supporting `?k=<key>` share-link bootstrap into an `HttpOnly; Secure; SameSite=Lax` HMAC-SHA256 signed session cookie (stripping `?k` via `303 See Other` with `Referrer-Policy: no-referrer`), HTML passphrase login (`POST /_auth/login`), logout (`POST /_auth/logout`), optional `Authorization: Bearer` for private agents, and `AccessGate.open` for loopback/tailnet-only deployments.
- **Private-only read-only Code Mode capabilities** (`privateWikiCodeMode` / `privateWikiExecuteCapability`) built on `@rat-stack/capability` and wired to `@rat-stack/code-mode`. Every capability declares `authorization: { action: "corpus:read", policyClass: "invoke", surfaces: ["cli", "code-mode", "session"] }` so public/external MCP (`"mcp"`) and HTTP API (`"http"`) projections are structurally refused with `AuthorizationDenied`.
- **Node filesystem loader & static prerenderer** (`@rat-stack/private-wiki/node`) kept strictly out of Cloudflare Worker bundles.

## Privacy rule

Paid or private corpora must **never** be committed to public repos, exposed via Cloudflare/Tailscale Funnel without an access gate, or mounted on public/external MCP endpoints. Keep all corpus files in the private repo and mount `@rat-stack/private-wiki` against that private corpus.

## Wire a private app

### 1. HTTP reader with passphrase + `?k=` session gate (Worker or Node)

```ts
import {
  AccessGate,
  PrivateWiki,
  handlePrivateWikiRequest,
} from "@rat-stack/private-wiki";
import { Effect, Layer, Redacted } from "effect";

const wikiLayer = Layer.mergeAll(
  PrivateWiki.fromSources(corpusSources, {
    brand: "Field Notes",
    title: "Field Notes Wiki",
  }),
  AccessGate.fromPassphrase({
    cookieName: "corpus_session",
    passphrase: Redacted.make(accessKey),
    queryParam: "k",
  })
);

export const serve = (request: Request) =>
  handlePrivateWikiRequest(request).pipe(Effect.provide(wikiLayer));
```

### 2. Directory loader + static prerender on Node (loopback / tailnet)

```ts
import { NodeServices } from "@effect/platform-node";
import { AccessGate, handlePrivateWikiRequest } from "@rat-stack/private-wiki";
import {
  prerenderPrivateWiki,
  privateWikiDirectoryLayer,
} from "@rat-stack/private-wiki/node";
import { Effect, Layer } from "effect";

const wikiLayer = Layer.mergeAll(
  privateWikiDirectoryLayer("/path/to/private-corpus", {
    brand: "Field Notes",
  }),
  AccessGate.open
).pipe(Layer.provide(NodeServices.layer));

export const handle = (request: Request) =>
  handlePrivateWikiRequest(request).pipe(Effect.provide(wikiLayer));

export const buildStaticSite = prerenderPrivateWiki({
  corpusDir: "/path/to/private-corpus",
  outDir: "/path/to/private-corpus/dist",
}).pipe(Effect.provide(NodeServices.layer));
```

### 3. Private read-only Code Mode for authorized local or Worker agents

Provide the `Sandbox` layer from `@rat-stack/code-mode/node` (`layerSubprocess`) locally or `@rat-stack/code-mode/cloudflare` (`layerWorkerLoader`) inside an authenticated private Cloudflare Worker:

```ts
import { Authorize } from "@rat-stack/capability/authorize";
import { layerSubprocess } from "@rat-stack/code-mode/node";
import { PrivateWiki, privateWikiCodeMode } from "@rat-stack/private-wiki";
import { Effect, Layer } from "effect";

const projection = privateWikiCodeMode({
  caller: "local-research-agent",
  deployment: "private-local",
});

export const queryLayer = projection.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      PrivateWiki.fromSources(corpusSources),
      Authorize.allowAll,
      layerSubprocess({ timeout: "5 seconds" })
    )
  )
);
```

## Remove the cartridge

Replace the consumer seam file with the disabled fallback:

```ts
export {
  declareCodeSandbox,
  disabledPrivateWikiRequest as handlePrivateWikiRequest,
  privateWikiDisabledLayer,
  siteSandbox,
} from "@rat-stack/private-wiki/off";
```

To remove the package completely from a downstream app:

1. Replace the seam with a plain 503/404 response handler and remove `privateWikiCodeMode` wiring (or point sandbox exports to `@rat-stack/capability/sandbox-off`).
2. Remove `"@rat-stack/private-wiki"` from the app's `package.json` and delete `packages/private-wiki` if vendored.
3. Run `pnpm install` and `pnpm turbo run check test build --summarize`.

No cloud storage, database, or queue state is owned by this cartridge; removing it leaves the private corpus files untouched.

## Check

Run `pnpm --filter @rat-stack/private-wiki check test build`. All unit, HTTP, access-gate, code-mode, prerender, and cartridge-removal tests use 100% synthetic fixture data.

## Conformance vectors

[`vectors/access-gate.v1.json`](vectors/access-gate.v1.json) holds 29 synthetic access cases. Decode them with `AccessGateVectors` and pass them to `runAccessGateVectors(vectors, open)` from [`src/conformance.ts`](src/conformance.ts). `open` turns the gate options into an `AccessGate` layer. The runner issues any session cookie through the gate, alters it when the case says so and compares the decision at the case's fixed time. The [reference test](test/conformance.test.ts) uses `AccessGate.fromPassphrase`.
