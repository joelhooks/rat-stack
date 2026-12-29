import { expect } from "@effect/vitest";
import { Drift, prepareCode } from "@rat-stack/code-snippets";
import { FenceHighlighter } from "@rat-stack/code-snippets/shiki";
import { Effect, FileSystem, Layer, Path, Schema } from "effect";
import * as Digest from "effect/crypto/Digest";
import { assert } from "vitest";

import { markdownDiscoveryLinks } from "../scripts/agent-discovery.ts";
import { codeComponent, collectCodeFences } from "../scripts/code-pipeline.ts";
import {
  createComponentRegistry,
  renderBrainDocument,
} from "../scripts/component-registry.ts";
import {
  assertDocumentTitle,
  deriveAgentMarkdown,
  parseLorePage,
  validateInternalLinks,
  withMarkdownTitle,
} from "../scripts/content-lib.ts";
import { renderDocumentShell } from "../scripts/document-html.ts";
import { emitAssets } from "../scripts/emit-assets.ts";
import { openGitSnapshot } from "../scripts/git-snapshot.ts";
import { renderMarkdownHtml } from "../scripts/markdown-html.ts";
import {
  ContentCatalog,
  contentPagePath,
  LoreSource,
  normalizeSources,
} from "../src/content-data.ts";

export const sourcePath = ".brain/resources/lore/file-inspection.mdfx";

export const route = "/lore/file-inspection";

export const origin = "https://reader.invalid";

export const excerpt = "packages/core/src/inspect-machine.ts";

export const pin = "a3f5a14861ce89913e82bea0f7ba02c83e8d4725";

export const workspace = new URL("../../../", import.meta.url).pathname;

export const source = `---
title: File inspection
description: An actor reads the file in a scope.
group: concept
terms: [File inspection]
sources: []
---

# File inspection

[Read this page](${route})

<HumanOnly>
Follow the diagram.
</HumanOnly>

<AgentOnly>
Call inspectFile.
</AgentOnly>

\`\`\`ts repo=rat-stack path=${excerpt} at=${pin} lines=27-31

\`\`\`
`;

export const fixture = Effect.fnUntraced(function* fixture() {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "rat-stack-sim-" });

  for (const file of [".brain/data/git-snapshot.json", excerpt]) {
    const destination = path.join(root, file);
    yield* fs.makeDirectory(path.dirname(destination), { recursive: true });
    yield* fs.copyFile(path.join(workspace, file), destination);
  }

  const snapshot = yield* openGitSnapshot(root, false);

  return { directory: path.join(root, "content"), root, snapshot };
});

type Fixture = Effect.Success<ReturnType<typeof fixture>>;

export const prepare = Effect.fnUntraced(function* prepare(
  { snapshot }: Fixture,
  markdown: string
) {
  const fences = collectCodeFences(markdown, sourcePath).map((node) => ({
    node,
    sourcePath,
  }));

  yield* snapshot.verifyFences(fences);

  return yield* prepareCode(fences).pipe(
    Effect.provide(Layer.provideMerge(Drift.layer, snapshot.sourceLayer))
  );
});

export const checkLinks = (text: string) => {
  validateInternalLinks({
    knownRoutes: new Set([route]),
    pageRoute: route,
    sourcePath,
    text,
  });
};

export const build = Effect.fnUntraced(function* build(input: Fixture) {
  const page = parseLorePage(sourcePath, source);
  expect(page.routePath).toBe(route);
  const code = yield* prepare(input, source);

  const registry = createComponentRegistry({
    Code: codeComponent(code.snippets),
  });

  const document = renderBrainDocument(
    source,
    "human",
    { sourcePath, pagePath: page.routePath },
    registry
  );

  const highlighter = yield* FenceHighlighter;

  const bodyHtml = renderMarkdownHtml(source, {
    root: document.root,
    sourcePath,
    highlight: highlighter.render,
  });

  const text = withMarkdownTitle(
    deriveAgentMarkdown(source, sourcePath, registry),
    page.title,
    bodyHtml
  );

  checkLinks(text);

  const shell = renderDocumentShell({
    agentPointerHtml: "",
    bodyHtml,
    description: page.description,
    discoveryLinks: markdownDiscoveryLinks(page.routePath),
    ogImageAlt: page.title,
    ogImageUrl: `${origin}/file.png`,
    origin,
    path: page.routePath,
    stylesheet: "",
    title: page.title,
  });

  const documentHtml = `<!doctype html><html><head>${shell.head}</head><body>${shell.body}</body></html>`;
  assertDocumentTitle(documentHtml, sourcePath);

  const digest = yield* (yield* Digest.Digest).digestHex(
    Digest.sha256,
    new TextEncoder().encode(text)
  );

  const lore = yield* Schema.decodeEffect(LoreSource)({
    ...page,
    digest,
    bodyMarkdown: text,
    text,
  });

  const resources = normalizeSources({
    lawSources: [],
    loreSources: [lore],
    skillSources: [],
  });

  const [resource] = resources;
  assert.isDefined(resource);
  const { routePath, title, id } = resource;
  const bytes = Buffer.byteLength(text);

  const catalog = yield* Schema.decodeEffect(ContentCatalog)({
    glossaryIndexMarkdown: "",
    glossaryTerms: [],
    homeMarkdownTemplate: "",
    imagePaths: [],
    loreIndexMarkdown: "",
    pageRoutes: [routePath],
    pages: [{ bytes, routePath, title }],
    resources,
    llmsFullBytes: 0,
    sizeSample: {
      htmlBytes: Buffer.byteLength(documentHtml),
      markdownBytes: bytes,
      routePath,
    },
    skillIndexMarkdown: "",
    stackPins: [],
    systemsIndexMarkdown: "",
  });

  const data = yield* Schema.decodeUnknownEffect(
    Schema.Array(Schema.Struct({ path: Schema.String, value: Schema.Json }))
  )([
    { path: "/_content/catalog.json", value: catalog },
    { path: "/_content/search.json", value: resources },
    { path: contentPagePath(id), value: resource },
  ]);

  const manifest = yield* emitAssets({
    data,
    directory: input.directory,
    images: [],
    pages: [{ routePath, documentHtml, text }],
  });

  return { manifest, resource };
});
