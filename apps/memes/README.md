# Meme template catalog

The catalog explains how classic meme formats work: where the captions go, what each line does, and where the joke turns. It does not generate memes. The production origin is `https://memes.ratstack.sh`; the Worker does not serve on `workers.dev` or appear in the main site's navigation or sitemap. Every response carries `X-Robots-Tag: noindex`, and `/robots.txt` disallows all crawlers. **Unlisted does not mean private.**

## Read

- `/` lists templates. `/t/<id>` and `/t/<id>.md` serve public lore, rights and source information, and a takedown link. If we don't host a base image, the page says so and links the provenance source.
- `/img/<id>` streams a public image without credentials. A token image requires `Authorization: Bearer <MEMES_READ_TOKEN>`. Missing, empty, or reused operator credentials never grant gated reads. Pending or removed images return 404.
- `/llms.txt` lists agent entry points. `/mcp` serves the sessionless `2026-07-28` protocol. Domain projects `MemesReadApi_ListTemplates_ask`, `MemesReadApi_SearchTemplates_ask`, and `MemesReadApi_GetTemplate_ask`. Their arguments contain an `input` object. Resolve `imageUrl` against the MCP origin; send the read bearer only to that origin if `imageRequiresToken` is true. A pending or removed image has `imageUrl: null`.

List and search return up to 16 summaries in slug order. Pass `next` as `input.after` to continue; `null` means done. Search matches a case-insensitive substring of names and aliases. The HTML and agent indexes accept `?after=<slug>`.

## Review and seed lore

`templates.json` records ten caption guides and the provenance review dated November 30, 2026. The source URLs identify the original where possible and link an origin reference elsewhere. Caption zones are provisional fractions of the conventional layout until the exact base image is attached. The uploader checks the rounded pixel bounds against the actual image dimensions: each zone needs at least one pixel of width and one row per declared line. This catches collapsed zones, not text fit. Review the exact crop before placing type. No licence or permission was verified for these base images. Do not upload the art based on these entries.

```sh
pnpm --filter @rat-stack/memes-server upload templates.json --lore-only --dry-run
```

After the desk reviews the lore and approves the target, supply `MEMES_OPERATOR_TOKEN` securely and drop `--dry-run`:

```sh
pnpm --filter @rat-stack/memes-server upload templates.json --lore-only --url https://memes.ratstack.sh
```

`--lore-only` calls `SaveTemplateLore`. New slugs start with `image._tag: Pending`. For existing slugs, it updates the name, aliases, zones, grammar, rules, and examples without changing provenance, rights, exposure, the image reference, or takedown state. The uploader validates the manifest before sending writes and prints each accepted slug in order. If a write fails, fix the error and rerun the manifest; identical saves do not add events. This is not an atomic batch. Lore-only mode opens no image files and sends no bytes. CI never seeds production.

## Image intake and takedown

Every save requires `rightsHolder`, HTTPS `sourceUrl`, `licence` (one SPDX ID or `none-known`), `permissionEvidence` (HTTPS or `null`), `rightsStatus`, a `reviewedAt` date, and `takedownStatus`. `exposure` defaults to `token`. A public image needs `rightsStatus: cleared`. The token gate is an access control, not a rights grant. Do not upload a real image without a separate hosting decision and a review of the exact file.

An approved image manifest also specifies `file`, relative to that manifest. Without `--lore-only`, the script validates the whole manifest and derives image type, dimensions, and SHA-256 before writing. It accepts PNG, JPEG, and WebP up to 8 MiB. It uses the operator bearer for `PUT /operator/images/<sha256>`, then Domain's `SaveTemplate` at `/operator/rpc`. The server verifies the stored size, media type, and digest before committing the reference. A run interrupted between the two steps may leave an unreferenced object; retry the same manifest to finish. An identical save adds no new event.

`/takedown` directs requests to `memes-takedown@ratstack.sh`. Production forwards this to the same verified address as Workshop. After review, invoke `MemesOperatorApi.clientHttp(<origin> + "/operator/rpc")` and call `RemoveTemplateImage(catalogId, { id }, { headers: { authorization } })` with the operator bearer. The command commits `takedownStatus: removed`, hides the image URL, and keeps the lore. Repeating it is safe. A later catalog save cannot undo it. This does not delete R2 bytes or recall copies people already downloaded. Do not delete objects without a separate retention decision.

## Check and recover

1. Validate the ten lore records with the `--lore-only --dry-run` command above. Validate the two existing solid-colour test files with `pnpm --filter @rat-stack/memes-server upload fixtures/templates.json --dry-run`. Never use the test images as creative bases or seed them in production.
2. Run `pnpm --filter '@rat-stack/memes*' test` for the Domain and local workerd checks. The workerd tests exercise both uploader modes, public and gated bytes, no-image lore, and operator takedown.
3. After an approved deploy, check `/robots.txt`, `/takedown`, and the former `workers.dev` address. Verify delivery from the takedown address to the Workshop forwarding destination. After the desk seeds lore, call `MemesReadApi_GetTemplate_ask` and verify `imageUrl: null`, source attribution, and the public HTML and Markdown pages.

The bounded `TemplateCatalog` event log is authoritative for lore, rights, takedowns, and image references. One Durable Object commits the event and state atomically. R2 owns only the bytes, keyed by SHA-256. No derived index or public bucket exists. The 32-template cap bounds the full state read, not a measured provider limit. Slice-one records remain readable as pending lore until reviewed under the new policy; their old images are not served.

To stop serving, plan removal of the custom domain while keeping both `workers.dev` and preview URLs disabled. Keep the Worker, Durable Object namespaces, and R2 bucket. Do not roll back to slice one after slice-two writes: the old Worker cannot read the new state or enforce recorded takedowns. Prefer a forward fix or disable the origin through an approved plan.

## Remove the cartridge

1. Replace the contents of `apps/infra/src/memes.ts` with `export { memesStack, memesTakedownMail } from "./memes-off.js";`. The Stack stays unchanged and stops declaring the Worker, the bucket, the `MemesTakedownForwardRule` mail rule and both outputs. Remove `@rat-stack/memes-server` from `apps/infra/package.json`.
2. Delete `apps/memes` and `packages/memes`. Remove the `MEMES_*` entries from `.env.schema`, the memes boundary from `scripts/turbo-inputs-source.ts` and the `apps/memes` entry from `tools/oxlint/landmines/baseline.json`.
3. Run `pnpm install` and `pnpm turbo run check test build --summarize`, then review the production plan with the owner.

Production retains the Worker, its Durable Object event log and the image bucket when their declarations go. The old Worker keeps serving until an operator removes its domain. Keep the takedown address working, and keep the takedown records, while any image is still reachable. Deleting the bucket or event log needs a separate decision.
