# X read cartridge

`@rat-stack/x` puts seven reads of public X data behind caller-scoped MCP and Code Mode. It does not mount HTTP, CLI, public MCP, or the site, and it does not make network calls. The host authenticates incoming requests, checks fleet sessions, supplies providers and records audit receipts. X and the search provider own the source data. Only optional pacing keeps process-local state. The cartridge has no data cache, credentials or audit store.

| Tool | Result | Host port |
| --- | --- | --- |
| `x_user` | Facts about the exact handle, never an inference from a display name | `XReader.user` |
| `x_posts` | A user's posts; optional case-sensitive RE2 search over text and every expanded URL | `XReader.posts` |
| `x_post` | One post with public metrics | `XReader.post` |
| `x_reception` | Direct replies, quotes, and posts by other authors linking the requested hostname or a subdomain | `XReader.post`, `XReader.reception` |
| `x_search` | Official X API v2 recent search, using X query syntax | `XReader.search` |
| `x_thread` | Provider-generated thread summary and its source posts | `XSearch.thread` |
| `x_trends` | Trending topics in provider rank order, with post counts when supplied | `XReader.trends` |

## Host contract

Use `xReadSurfaces(authenticate)` from `@rat-stack/x`. `authenticate` returns an opaque, non-secret caller ID after checking the transport credentials. Supply `XSessions.find(caller)` with the active `FleetSession` (`principalClass: "shitrat-session"` and a non-secret `principal`); missing, revoked and other classes have no tools. Never return an authorization header as a caller ID. The handler checks the session again after provider I/O. Supply MCP's server layer or Code Mode's sandbox layer at the host. Do not use an outer transport recorder that captures request bodies, auth headers, parameters, or tool results.

Import the ports and write schemas from `@rat-stack/x/ports`, read schemas from `@rat-stack/x/schemas`, and tagged failures from `@rat-stack/x/failures`. Adapt the official [X API v2](https://docs.x.com/x-api) wire response into the declared subset. Preserve string IDs, `created_at`, `public_metrics`, `referenced_tweets` and `entities.urls[].expanded_url`. Use `NotFound` for a missing single lookup and keep provider refusals distinct. Map a 429 to `RateLimited` with `resetAt` as Unix milliseconds. Do not pass response headers, provider exceptions or their body strings through the failure channel.

- All window times are Unix milliseconds. Windows are `[since, until)`, with `until` set at admission. Recent search, reception and thread evidence use the last seven days. A start before that edge or at or after `until` is `OutsideWindow`. Report any narrower provider window with the same typed failure; do not silently move the start. User timelines may ask further back, but must not imply complete coverage when X limits history. Point lookups have `window: null`.
- Each batch port accepts `window` and `scanLimit: 100`. Page only within the window. Return at most 100 candidates, newest first, and set `hasMore` if a scan or upstream cap leaves uninspected candidates. If the provider cannot establish coverage, do not return an empty complete page. For reception, supply a bounded union of candidates from reply, quote and domain lookups, using the post's ID and author. The cartridge classifies the candidates, preserves provider order and counts an overlapping quote/link once. For threads, generate the summary using evidence in the requested window, not an unbounded search. `XSearch.search` reserves a natural-language port for hosts; it is not an additional caller tool.
- `scanned` counts candidate rows inspected before local filtering; a point lookup counts one. `limit` caps the returned matches (default 20, max 100). `truncated` means the scan stopped at a cap or matching results were omitted by `limit`. Filtering by itself is not truncation. A legitimate complete search with no matches has no posts and is not truncated. RE2 bounds regex matching without running caller patterns in the native backtracking engine; unsupported syntax returns `InvalidRegex`.
- Request full post text, including `note_tweet.text` when the official API supplies it. Normalize it into `Post.text` on every read path, including thread evidence. Use `textComplete: true` only when the text is known to be whole. Otherwise return the available opening and `textComplete: false`. This field says nothing about page coverage (`truncated`).
- `x_trends` takes `location: "worldwide"` or a positive integer provider location ID (WOEID for X). Translate `"worldwide"` to the adapter's worldwide location. Return at most 100 topics in provider rank order. Omit unknown `postCount`; preserve a reported zero. Unknown locations or provider failures are typed failures, not empty successful responses.
- Lease the provider credential per operation inside the host adapter. Never include it in port values, exceptions, spans or logs. The cartridge decodes provider payloads, discards excess fields and refuses recognized credential shapes in returned text, expanded URLs and summaries. This is a backstop for identifiable formats, not a detector for arbitrary opaque strings. Only the host knows the actual leased credential and must keep it out of payloads.
- Supply `XAudit.record` for one receipt per admitted read, including failure and interruption. Receipts contain caller ID, action, time, outcome and the returned record count, never the query or content. Count calls by caller and alarm on `RateLimited` receipts outside the request path. Without pacing, call totals and previous 429s do not impose a local quota. `X.read.audit` records only the outcome on a fixed span template. Pre-entry denials expose no tools and do not count as admitted reads.

### Optional caller pacing

Provide one shared `xPacingLayer({ perMinute, perDay, maxWaitMs })` to the host runtime for both surfaces. Key it by the opaque authenticated caller ID: keep those IDs stable for callers who should share a budget. Positive integer budgets and a whole-millisecond wait from zero to one day are required. Omit the layer to turn pacing off.

Pacing spaces provider-port calls by at least `ceil(60_000 / perMinute)` milliseconds per caller, including calls in the same read and attempts that fail upstream. Daily budgets reset at UTC midnight; minute spacing still applies across midnight. The wait allowance is shared by the calls in one read and does not bound host session or provider I/O. Calls that cannot enter in time, or run out of daily budget, return `RateLimited { resetAt }` without starting that provider-port call. The layer does not retry or persist across process restarts, and it does not account for hidden provider calls inside an adapter or traffic from other processes.

An admitted read still produces one receipt. Its optional `pacing` entries record each allowed port call (`paced`, with `waitedMs`, including zero) and each local refusal (`budget-refused`, with `resetAt`). Count the entries by caller to alarm; don't log the input or returned content. Interrupted waits dispatch nothing and don't spend a call.

## Frozen write ports (not mounted)

`@rat-stack/x/ports` declares these operations, all returning an Effect with a `ProviderFailure` error channel and no service requirements:

| Operation | Input | Receipt |
| --- | --- | --- |
| `mediaUpload` | `{ media, mediaType, mediaCategory }` | `{ mediaId }` |
| `mediaMetadata` | `{ mediaId, altText }` | `{ mediaId }` |
| `post` | `{ text, mediaIds? }` | `{ postId }` |
| `reply` | `{ postId, text, mediaIds? }` | `{ postId }` |
| `like` | `{ postId }` | `{ liked }` |
| `follow` | `{ userId }` | `{ following, pending }` |
| `dm` | `{ userId, text }` | `{ eventId }` |
| `articleDraft` | `{ title, body }` | `{ draftId }` |
| `articlePublish` | `{ draftId }` | `{ articleId }` |

`mediaIds` is an optional ordered non-empty list of 1–20 X media IDs (`^[0-9]{1,19}$`, attached in array order on `POST /2/tweets`). `mediaUpload` covers `POST /2/media/upload` across the X API v2 `media_category` enum (`tweet_image`, `tweet_video`, `tweet_gif`, `dm_image`, `dm_video`, `dm_gif`, `subtitles`); `mediaMetadata` covers `POST /2/media/metadata` alt text (1–1,000 characters). There is no production writer or write capability. The fake refuses every write. When writes are added, reuse the desk decision-record guard with `desk.answer`'s `specificsHash` (including ordered `mediaIds`); do not add another approval path.

## Conformance

`@rat-stack/x/vectors/read.v1.json` (`packages/x/vectors/read.v1.json`) is the portable read suite. Decode it with `XReadVectors` from `@rat-stack/x/conformance`. Run `runXReadVectors(vectors, open)` against host adapters pointed at a scripted provider fixture, with the synthetic mappings in `@rat-stack/x/fake` as the reference. `open` gets the case and supplies its `reader` and `search`. Assert that every case passes. The runner fixes the clock per case and checks output or typed failure after normalization at the real read boundary. No production credential or live provider is needed. Run `pnpm --filter @rat-stack/x test` for the reference suite and the caller-surface checks.

## Remove the cartridge

Omit `xReadSurfaces` and the reader/session/audit layers from the host, remove the dependency, and delete `packages/x`. No resources are provisioned; audit retention belongs to the host. The site and CLI typecheck without the cartridge in the removal matrix.
