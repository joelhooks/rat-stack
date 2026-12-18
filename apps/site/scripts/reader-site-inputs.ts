import { CommunityIndex } from "@rat-stack/core/community-graph";
import { CafeData, Prompt } from "@rat-stack/core/contracts";
import { firstUseLinker } from "@rat-stack/lore/wiki-compiler";
import { Effect, FileSystem, Path, Schema } from "effect";
import { DomUtils, parseDocument } from "htmlparser2";

import { ReaderVideoMetadata } from "../../web/src/page-descriptor.ts";
import { ContentAssetManifest } from "../src/asset-manifest.ts";
import {
  staticAssetGeneration,
  tokenmaxxDocumentHtml,
  tubeRoutes,
} from "../src/bundled-content.generated.ts";
import { ContentCatalog } from "../src/content-data.ts";
import { markdownDiscoveryLinks } from "../src/content-links.ts";
import { compileReaderNodes } from "./reader-body-document.ts";
import { ReaderInputError } from "./reader-input-error.ts";

export const readerGlossary = (
  inputs: ReaderSiteInputs,
  route: string,
  prose: readonly string[]
) => {
  const weave = firstUseLinker(inputs.glossaryTerms, route);

  const entries = new Map<
    string,
    { start: number; end: number; href: string }[]
  >();

  for (const text of prose) {
    weave(text, (label, href, start) => {
      const spans = entries.get(text) ?? [];
      spans.push({ start, end: start + label.length, href });
      entries.set(text, spans);

      return label;
    });
  }

  return Object.fromEntries(entries);
};

export const readerReferences = (page: {
  readonly html: string;
  readonly path: string;
}) => {
  const document = parseDocument(page.html);

  const section = DomUtils.findOne(
    (node) => node.name === "div" && node.attribs.id === "relationships",
    document.children
  );

  return {
    anchors: [],
    backlinks: [],
    connections:
      section === null ? [] : compileReaderNodes([section], page.path),
  };
};

const envelope = Schema.Struct({
  data: ContentCatalog,
  generation: Schema.String,
});

const readerSource = Schema.Struct({
  cafe: CafeData,
  community: CommunityIndex,
  generation: Schema.String,
  home: Schema.String,
  loreTermTargets: Schema.Array(
    Schema.Struct({ routePath: Schema.String, term: Schema.String })
  ),
  prompts: Schema.Array(
    Schema.Struct({ ...Prompt.fields, sourcePath: Schema.String })
  ),
});

const indexSources = new Map([
  ["/", "VISION.md"],
  ["/lore", ".brain/resources/lore"],
  ["/cartridges", "packages"],
  ["/systems", ".brain/areas"],
  ["/skills", "skills"],
  ["/glossary", ".brain/resources/lore"],
]);

const jsonLdPolicy = (path: string) => {
  if (path === "/") {
    return "WebSite";
  }

  return path.startsWith("/lore/") || path.startsWith("/systems/")
    ? "TechArticle"
    : "none";
};

const decodeDates = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      dateModified: Schema.optional(Schema.String),
      datePublished: Schema.optional(Schema.String),
    })
  )
);

const decodeVideoMetadata = Schema.decodeSync(
  Schema.fromJsonString(ReaderVideoMetadata)
);

const tubeRouteSet = new Set(tubeRoutes.map((video) => `/tube/${video.slug}`));

export const documentMetadata = (path: string, html: string) => {
  const document = parseDocument(html);
  const tags = DomUtils.getElementsByTagName("meta", document.children);
  const title = DomUtils.getElementsByTagName("title", document.children).at(0);

  const description = tags.find((tag) => tag.attribs.name === "description")
    ?.attribs.content;

  const image = tags.find((tag) => tag.attribs.property === "og:image")?.attribs
    .content;

  const ogImageAlt = tags.find((tag) => tag.attribs.property === "og:image:alt")
    ?.attribs.content;

  if (
    ogImageAlt === undefined ||
    title === undefined ||
    description === undefined ||
    image === undefined
  ) {
    throw new Error(`Reader metadata is incomplete at ${path}`);
  }

  const structuredData = DomUtils.getElementsByTagName(
    "script",
    document.children
  ).find((element) => element.attribs.type === "application/ld+json");

  const structuredText =
    structuredData === undefined
      ? undefined
      : DomUtils.textContent(structuredData);

  const dates = structuredText === undefined ? {} : decodeDates(structuredText);

  return {
    ...dates,
    canonicalPath: path,
    description,
    discoveryLinks: markdownDiscoveryLinks(path),
    jsonLd: jsonLdPolicy(path),
    ogImageAlt,
    ogImagePath: image.replace("__RATSTACK_ORIGIN__", ""),
    robots: tags.some(
      (tag) =>
        tag.attribs.name === "robots" && tag.attribs.content === "noindex"
    )
      ? "noindex"
      : "index",
    title: DomUtils.textContent(title),
    video:
      structuredText !== undefined && tubeRouteSet.has(path)
        ? decodeVideoMetadata(structuredText)
        : undefined,
  };
};

export const readerAssetInputs = Effect.gen(function* readerAssetInputs() {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const root = new URL("../dist/content/", import.meta.url).pathname;

  const manifest = yield* fs
    .readFileString(paths.join(root, "manifest.json"))
    .pipe(
      Effect.flatMap(
        Schema.decodeUnknownEffect(Schema.fromJsonString(ContentAssetManifest))
      )
    );

  return {
    directory: paths.join(root, "assets", manifest.generation),
    documents: paths.join(root, "documents", manifest.generation),
    manifest,
  };
});

export const prepareReaderSiteInputs = Effect.gen(
  function* prepareReaderSiteInputs() {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const { directory, documents, manifest } = yield* readerAssetInputs;

    const catalog = yield* fs
      .readFileString(paths.join(directory, "_content/catalog.json"))
      .pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(Schema.fromJsonString(envelope))
        )
      );

    if (catalog.generation !== manifest.generation) {
      return yield* Effect.die(
        new Error("Reader inputs and catalog generations differ")
      );
    }

    const resourceFor = (route: string) =>
      catalog.data.resources.find((resource) => resource.routePath === route);

    const readPage = (entry: (typeof manifest.pages)[number]) =>
      fs.readFileString(paths.join(documents, entry.document.slice(1))).pipe(
        Effect.flatMap((html) =>
          Effect.try({
            catch: (cause) =>
              new ReaderInputError({
                cause,
                message: `Cannot read page descriptor at ${entry.route}; regenerate its HTML metadata`,
                sourcePath: entry.route,
              }),
            try: () => ({
              html,
              metadata: documentMetadata(entry.route, html),
              path: entry.route,
              sourcePath:
                resourceFor(entry.route)?.sourcePath ??
                indexSources.get(entry.route) ??
                "apps/site/scripts/generate-content.ts",
              status: 200,
            }),
          })
        )
      );

    const manifestPages = yield* Effect.forEach(manifest.pages, readPage, {
      concurrency: 32,
    });

    if (staticAssetGeneration !== manifest.generation) {
      return yield* new ReaderInputError({
        message:
          "The bundled tokenmaxx document and the content manifest have different generations; regenerate content before building the reader",
        sourcePath: "apps/site/src/bundled-content.generated.ts",
      });
    }

    const tokenmaxxHtml = tokenmaxxDocumentHtml;

    const pages = [
      ...manifestPages,
      {
        html: tokenmaxxHtml,
        metadata: documentMetadata("/tokenmaxx", tokenmaxxHtml),
        path: "/tokenmaxx",
        sourcePath: "apps/site/content/tokenmaxx.md",
        status: 200,
      },
    ];

    const source = yield* fs
      .readFileString(
        new URL("../dist/reader-source.json", import.meta.url).pathname
      )
      .pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(Schema.fromJsonString(readerSource))
        )
      );

    if (source.generation !== manifest.generation) {
      return yield* Effect.die(
        new Error("Reader source and manifest generations differ")
      );
    }

    return {
      cafe: source.cafe,
      community: source.community,
      directory,
      generation: manifest.generation,
      glossaryTerms: catalog.data.glossaryTerms,
      homeSource: source.home,
      images: manifest.images,
      loreTermTargets: source.loreTermTargets,
      pages,
      prompts: source.prompts,
    };
  }
);

export type ReaderSiteInputs = Effect.Success<typeof prepareReaderSiteInputs>;
