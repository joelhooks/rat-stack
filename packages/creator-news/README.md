# Creator news

Turn a reviewed JSON snapshot into a chronological reader and an Atom feed. Readers can browse by format, creator or project. Each headline links to the original. A release that appears in two registries gets one headline and both links.

## Try it locally

From the workspace root, run the preview with the synthetic edition in [test/fixture.ts](test/fixture.ts).

```sh
pnpm install --frozen-lockfile
pnpm --filter @rat-stack/creator-news preview
```

Open [the reader](http://127.0.0.1:8791/news/) or [the feed](http://127.0.0.1:8791/feed.xml). The preview binds to loopback and denies outbound network connections. The example links use reserved domains. Press Ctrl+C to stop.

```sh
pnpm turbo run check test build --filter=@rat-stack/creator-news --summarize
```

The suite compares the static export with the HTTP responses, exercises input rejection and release grouping, and runs the bundled reader in `workerd`.

## Prepare an edition

The host owns collection and editorial review. Supply a full JSON array as text. Every item needs exactly five fields.

```json
[
  {
    "creator_slug": "river",
    "source": "blog",
    "title": "Writing a parser",
    "url": "https://journal.example/notes/parser",
    "published_at": "2026-03-01T00:00:00.000Z"
  }
]
```

Use UTC timestamps with milliseconds. Supported sources are `blog`, `youtube`, `github` and `npm`. A title must fit on one line and use at most 220 characters. Only include material cleared for public reading. Escaping a title preserves its words, so review the text before export.

Supply the trusted `Publication` separately. It names the publication, its stable Atom ID and its update time. Each source rule must match the creator, source, exact HTTPS host and approved path with query. Restrict paths to known public articles, video IDs, packages or release tags. A shared host can also serve material outside the publication.

For releases, use the same project name for both registries. The reader takes the version from the end of the URL, groups it by creator and project, and uses the newest publication time. Set `sample` to `"release"` or `"tag"` on rules for sample entries. A bad row refuses the whole edition. A valid empty array clears it.

## Use the files

`buildNews(text, publication)` returns an Effect that produces a map of file names to bodies and media types. Rebuild from scratch when the source changes. The reader has no network client, database or scheduled work.

For a Worker, provide `CreatorNews.layer(text, publication)` to `handleNewsRequest(request)`. Build the layer once per edition. The [preview](preview/worker.ts) shows how to serve a prebuilt map. GET and HEAD serve the reader at `/` or `/news/`, plus `feed.xml`, `robots.txt` and `/healthz`. Responses request no indexing. Keep the preview local because robots directives do not control access.

For a filesystem export, provide the platform's file and path services to `writeNews(text, newDirectory, publication)` from `@rat-stack/creator-news/node`. It requires a fresh directory. Switch to that directory only after the write succeeds so stale pages disappear and a partial build never replaces a working edition.

## Remove the cartridge

This workspace has no mounted host. A consumer can switch its handler to `disabledNewsRequest` from `@rat-stack/creator-news/off` for a 503 response. To remove the dependency entirely, drop the route and layer, then remove the package. In this workspace also remove its unmounted entry in `scripts/cartridge-seams.ts`, its temporary test directory declaration in `scripts/turbo-inputs-source.ts` and the package listing in `AGENTS.md`. Run `pnpm install` and the workspace checks.
