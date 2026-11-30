# Meme template catalog

## What it does

This Worker pairs blank base images with joke grammar, rules, and worked examples. A caption zone is a rectangle that marks where one label goes. The catalog does not generate captions or edit images.

## The standard

The Domain aggregate owns the lore and provenance. R2 owns the original image bytes, keyed by SHA-256. An upload requires a source URL, rights holder, licence or hosting stance, hosting risk, and a note.

Only operators can upload images or change entries. Reads do not require credentials. The Worker has no custom domain or public-site route. `X-Robots-Tag: noindex` discourages indexing; anyone who knows the Worker origin can read. Never put private or unapproved material here.

## Read

- `/` lists templates. `/t/<id>` shows the image and lore. `/t/<id>.md` returns the same lore as Markdown. `/llms.txt` lists agent entry points.
- `/img/<id>` streams the selected bytes from a non-public R2 bucket. The Domain record selects the object by SHA-256, not by mutable name.
- `/mcp` serves the sessionless `2026-07-28` protocol. Domain projects `MemesReadApi_ListTemplates_ask`, `MemesReadApi_SearchTemplates_ask`, and `MemesReadApi_GetTemplate_ask`. Their arguments contain an `input` object. Resolve `imageUrl` against the MCP endpoint's origin.

List and search return up to 16 summaries, in slug order. Send `next` back as `input.after` to continue; `null` means done. Search matches a case-insensitive substring of the name or aliases. The HTML and agent indexes accept `?after=<slug>`.

## Prepare and upload

From the repository root, inspect and validate the two synthetic entries without credentials, network, or writes:

```sh
pnpm --filter @rat-stack/memes-server upload fixtures/templates.json --dry-run
```

Each manifest entry supplies a slug, local path relative to the manifest, source fields, and full lore. The script validates the whole manifest and derives image type, dimensions, and SHA-256 from each local file before it writes anything. It accepts PNG, JPEG, and WebP inputs up to 8 MiB; retain the approved original bytes. The two checked-in PNGs are solid test colours, **not canonical bases**. Their source fields describe the fixtures, not any rights to the original formats.

After the desk approves the exact source and hosting stance, provide `MEMES_OPERATOR_TOKEN` securely and run:

```sh
pnpm --filter @rat-stack/memes-server upload /path/to/manifest.json --url https://worker-origin.example
```

The Worker must have the same token bound. The script sends each image to `PUT /operator/images/<sha256>` first. The Worker checks the token, checksum, and media signature. Only after that upload succeeds does the script call Domain's `SaveTemplate` against `/operator/rpc/`. Before committing, the Worker reads the referenced object and checks its byte length, media type, and SHA-256. Missing or empty token configuration denies both writes. A run can stop between two writes; retry the same manifest to finish. R2 keys are content-addressed, and an identical template save emits no new event. Replaced or unreferenced objects are not deleted by this script.

## How to check

1. Run the dry run above to validate both synthetic fixtures.
2. Run `pnpm --filter '@rat-stack/memes*' test` to check the Domain model and the bundled Worker.
3. On an approved stage, call `MemesReadApi_GetTemplate_ask` and fetch its `imageUrl` from the same origin.
4. Compare the downloaded bytes with the returned SHA-256 and check for `X-Robots-Tag: noindex`.

## Storage and scope

The `TemplateCatalog` aggregate event log owns the lore. Domain commits each change and its state atomically in one Durable Object. The read queries use its bounded state directly; there is no separate index to repair. The initial catalog holds up to 32 templates. The cap bounds the full lore state loaded and scanned from one Durable Object per read; it is a slice-one budget, not a measured Cloudflare limit. For slice two, measure serialized state size and read cost, then move lore to one aggregate per template and page summaries through a rebuildable index. Migrate the existing slugs and image keys before switching readers. R2 owns only image bytes. The operator upload script is the writer of both facts, and its two steps are not a distributed transaction.

## Stop serving

Set `workersDev.enabled` to `false` in `apps/memes/src/memes-worker.ts` and leave `previewsEnabled` off. If a custom route has since been added, remove that route too. Preview the stack and confirm it keeps the Worker, Durable Object namespaces, and R2 bucket. After an approved apply, verify the old origin no longer serves the catalog. This shuts off serving without deleting lore or images.

To remove the cartridge, remove the `MemesWorker` and `MemeImages` declarations, exports, and dependency from `apps/infra`, then remove `apps/memes`, `packages/memes`, and the token declaration. Review an Alchemy plan before any resource removal; production bucket retention does not replace backups.
