// @effect-diagnostics-next-line nodeBuiltinImport:off -- Build-only hashing uses Node's stable SHA-256 implementation.
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

import { NodeCrypto, NodeRuntime, NodeServices } from "@effect/platform-node";
import { skillBundlePath } from "@rat-stack/capability/skill-bundle";
import {
  Drift,
  normalizeCodeLanguage,
  parseCodeRequest,
  prepareCode,
} from "@rat-stack/code-snippets";
import type { Diagnostics, Highlighter } from "@rat-stack/code-snippets";
import { FenceHighlighter, shikiLayer } from "@rat-stack/code-snippets/shiki";
import {
  CafeDirectory,
  cafeNewsFile,
  cafePeopleFile,
  cafeProjectsFile,
  decodeCafeData,
  listPeople,
  readPerson,
} from "@rat-stack/core";
import { unlistedAuthors } from "@rat-stack/core/cafe-people";
import { CafeData } from "@rat-stack/core/contracts";
import { buildLoreGraph, LoreGraphSnapshotSchema } from "@rat-stack/lore/build";
import type { LoreBuildPage } from "@rat-stack/lore/build";
import { isBrainSource, listBrainSources } from "@rat-stack/lore/wiki-compiler";
import {
  cleanOgEmoji,
  ogAssets,
  ogImagePath,
  renderRatPng,
} from "@rat-stack/og";
import type { OgPage } from "@rat-stack/og";
import {
  Array as Arr,
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
  Stream,
} from "effect";
import type { Scope } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import type { Root } from "mdast";

import {
  videoObject,
  videoPagePath,
  videoPageDescription,
  tubePageVideos,
} from "../../web/src/client/tube/data.ts";
import {
  allStarsCopy,
  directoryCopy,
  newsCopy,
} from "../../web/src/features/cafe/copy.ts";
import { newsOrder } from "../../web/src/features/cafe/news-order.ts";
import { searchCopy } from "../../web/src/features/docs-copy.ts";
import {
  tubeCopy,
  tubeDataPath,
  tubeRoutePath,
} from "../../web/src/features/tube/copy.ts";
import {
  ContentResourceSchema,
  normalizeSources,
  contentPagePath,
  indexedEntriesPath,
} from "../src/content-data.ts";
import { markdownDiscoveryLinks } from "../src/content-links.ts";
import { contentWithOrigin } from "../src/content-origin.ts";
import { publicPaths, sitemapPaths } from "../src/content-routes.ts";
import { tokenmaxxTitle } from "../src/house-ad-copy.ts";
import { readText as agentTextOf } from "../src/page-chrome.ts";
import { backlinksFor, buildBacklinkIndex } from "./backlink-lib.ts";
import {
  allStarsIndexMarkdown,
  allStarsProfileMarkdown,
  cafeDirectoryMarkdown,
  cafeNewsMarkdown,
} from "./cafe-pages.ts";
import { collectBuildFences } from "./code-inputs.ts";
import { codeComponent, collectCodeFences } from "./code-pipeline.ts";
import type { ComponentRegistry } from "./component-registry.ts";
import {
  agentPointerHtml,
  componentContext,
  createComponentRegistry,
  renderAgentPage,
  renderBrainDocument,
  renderComponent,
} from "./component-registry.ts";
import {
  buildBlockIndex,
  contentBlocksFor,
  paragraphAnchors,
} from "./content-blocks.ts";
import { openContentCache } from "./content-cache.ts";
import type { ContentCache } from "./content-cache.ts";
import {
  assertDocumentTitle,
  assertLoreTerms,
  assertGlossaryLinks,
  frontmatterValue,
  glossaryEntries,
  glossaryMarkdown,
  dropOffSiteImages,
  assertSkillGroups,
  buildError,
  ContentBuildError,
  debtLedgerMarkdown,
  deriveAgentMarkdown,
  deriveHtmlMarkdown,
  encodeIco,
  isDebtSourcePath,
  linkLoreTerms,
  loreLinkTargets,
  loreTermTargets,
  parseDebtLintOutput,
  parseLorePage,
  renderBibliography,
  responsiveTables,
  sectionOf,
  SYSTEMS_DIRECTORY,
  validateInternalLinks,
  violation,
  withMarkdownTitle,
} from "./content-lib.ts";
import type {
  CopyPromptSpec,
  DebtLintResult,
  LoreTermTarget,
} from "./content-lib.ts";
import { linkStackEntities } from "./content-links.ts";
import {
  createRefComponent,
  extractBlockReferences,
  refIndexComponent,
  validateBlockReferences,
} from "./content-references.ts";
import { handLorePath, lawSpecs, resolveSourcePath } from "./content-specs.ts";
import type { SourceSpec } from "./content-specs.ts";
import {
  brainChangeArgs,
  brainRenameParent,
  dailyLogMarkdown,
  historyArgs,
} from "./daily-log.ts";
import { referenceBodies, writeDocFences } from "./doc-fences.ts";
import { renderCopyPrompt, renderDocumentShell } from "./document-html.ts";
import { emitAssets } from "./emit-assets.ts";
import { openGitSnapshot } from "./git-snapshot.ts";
import {
  glossaryFirstUseWarnings,
  glossaryFirstUseWarningText,
} from "./glossary-first-use.ts";
import { homeFeaturedMarkdown } from "./home-featured.ts";
import { buildLearningDeck } from "./learn-deck.ts";
import { collectLearnSnippets } from "./learn-snippets.ts";
import { llmsFullText } from "./llms-full.ts";
import { renderMarkdownHtml } from "./markdown-html.ts";
import {
  hasNewsCallout,
  newestNewsTitle,
  renderNewsCallout,
  withNewsPointer,
} from "./news-callout.ts";
import { renderOgCards } from "./og-render-pool.ts";
import { validateOgRoutes } from "./og-route-gate.ts";
import { peerPins, PeerRows, renderPeers, stackPins } from "./peers.ts";
import { portableSkills } from "./portable-skills.ts";
import { validatePromptSources } from "./prompt-source.ts";
import {
  groupUnlinkedMentions,
  linkedFromComponent,
  unlinkedMentionsComponent,
} from "./reference-components.ts";
import {
  glossaryEntry,
  indexedEntry,
  indexedResources,
  pinnedPackageNames,
  rootedPath,
} from "./search-index.ts";
import { securityAuditContent } from "./security-audit-content.ts";
import { contentDates, pageTitle, structuredData } from "./seo-metadata.ts";
import { nodeText, stableHeadingIds } from "./stable-heading-ids.ts";
import type { HastNode } from "./stable-heading-ids.ts";
import {
  contentCodeSpans,
  contentRoot,
  countHtmlElements,
  stringifyContentMarkdown,
  normalizeHtmlAttributeNewlines,
  visitContentNodes,
} from "./svx-ast.ts";
import { buildHelpGuide } from "./tokenmaxx-help.ts";
import { buildWorkshop } from "./tokenmaxx-workshop.ts";
import {
  decodeTubeData,
  tubeBuildError,
  tubeMarkdown,
  validateTubeConcepts,
  tubeGaps,
  tubeVideoMarkdown,
} from "./tube-pages.ts";
import {
  collectUnlinkedProse,
  findUnlinkedMentions,
  UnlinkedMentionsSchema,
} from "./unlinked-mentions.ts";
import type { UnlinkedProse } from "./unlinked-mentions.ts";
import { wikiProseWarnings, wikiProseWarningText } from "./wiki-prose.ts";
import { writeFileAtomically } from "./write-file-atomically.ts";

const originToken = "__RATSTACK_ORIGIN__";

const repoUrl = "https://github.com/joelhooks/rat-stack";

const repoPathToken =
  /^(?:\.brain|\.pi|\.cursor|\.claude|apps|packages|scripts|skills|vendor)\/[\w./-]+$|^[\w.-]+\.(?:md|ts|js|json|yml|yaml|toml|schema)$/u;

const emptyTargets: ReadonlyMap<string, string> = new Map();

const codeSpans = (text: string): readonly string[] => [
  ...new Set(
    contentCodeSpans(text)
      .map((span) => span.trim())
      .filter((span) => span !== "")
  ),
];

const componentRegistry = createComponentRegistry();

const pointerInput = {
  attributes: {},
  children: contentRoot([]),
  name: "AgentPointer",
  placement: "block",
} as const;

const pointerContext = componentContext();

const agentPointerMarkdown = stringifyContentMarkdown(
  contentRoot(
    renderComponent(componentRegistry, "agent", pointerInput, pointerContext)
  )
);

const agentPointerHumanHtml = stringifyContentMarkdown(
  contentRoot(
    renderComponent(componentRegistry, "human", pointerInput, pointerContext)
  )
).trim();

const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

interface PublicSpec extends SourceSpec {
  readonly rawText: string;
  readonly text: string;
}

interface DocumentProps {
  readonly bodyHtml: string;
  readonly discoveryLinks:
    | ReturnType<typeof markdownDiscoveryLinks>
    | readonly [];
  readonly newsCalloutHtml?: string;
  readonly noindex?: boolean;
  readonly stylesheet: string;
  readonly breadcrumbHref?: string;
  readonly breadcrumbLabel?: string;
  readonly breadcrumbName?: string;
  readonly contentDates?: ReturnType<typeof contentDates>;
  readonly description: string;
  readonly ogImageUrl: string;
  readonly origin: string;
  readonly path: string;
  readonly title: string;
}

const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");

const linkCodeSpans = (
  targets: ReadonlyMap<string, string>
): (() => (tree: HastNode) => void) => {
  const visit = (node: HastNode, insideBlock: boolean): void => {
    const children = node.children ?? [];

    for (const [index, child] of children.entries()) {
      if (!insideBlock && child.tagName === "code") {
        const href = targets.get(nodeText(child).trim());

        if (href !== undefined) {
          children[index] = {
            children: [child],
            properties: { href },
            tagName: "a",
            type: "element",
          };
          continue;
        }
      }

      visit(
        child,
        insideBlock ||
          child.tagName === "pre" ||
          child.tagName === "a" ||
          child.tagName === "th"
      );
    }
  };

  return () => (tree) => {
    visit(tree, false);
  };
};

const isContentFile = (file: string) =>
  file.endsWith(".md") || isBrainSource(file);

const compileName = (spec: SourceSpec) => {
  if (isContentFile(spec.sourcePath)) {
    return spec.sourcePath;
  }

  return isContentFile(spec.title) ? spec.title : `${spec.title}.md`;
};

const tagline =
  "An Effect stack so pure (aspirational) Kit Langton will blush.";

const linkedTagline = tagline.replace(
  "(aspirational)",
  "[(aspirational)](/debt.md)"
);

const trapRoutePath = "/--no-verify" as const;

const tokenmaxxRoutePath = "/tokenmaxx" as const;

const dillonPosterSourcePath = "apps/site/content/video/dillon-mulroy-di.jpg";

const dillonPosterRoutePath =
  "/lore/dependency-injection-is-the-reason-to-choose-effect/dillon-mulroy-di.jpg";

const unsubscribeBody = `
<h1>Unsubscribe</h1>
<p>__UNSUBSCRIBE_MESSAGE__</p>
__UNSUBSCRIBE_FORM__
`;

const interestResultBody = `
<h1>__INTEREST_HEADING__</h1>
<p>__INTEREST_MESSAGE__</p>
__INTEREST_LINK__
`;

const interestConfirmBody = `
<h1>Confirm your email</h1>
<p>You asked to hear about "${tokenmaxxTitle}," a four-hour workshop on agent harnesses at ratstack.sh. Confirm your email to get one email when the date is set, and that's it.</p>
<form method="post" action="/tokenmaxx/confirm">
<input type="hidden" name="token" value="__INTEREST_TOKEN__" />
<p><button type="submit">Confirm my email</button></p>
</form>
`;

const noVerifyMarkdown = `# No verify.

The rat looks disappointed. The hook still runs.

Read [the fence](/lore/the-fence) and [the command policy](https://github.com/joelhooks/rat-stack/blob/main/scripts/vcs-command-policy.js).
`;

const renderPromptHtml = (spec: CopyPromptSpec) =>
  normalizeHtmlAttributeNewlines(renderCopyPrompt(spec), "data-text");

const defaultGraphRegistry = createComponentRegistry({
  Ref: { agent: () => [], human: () => [] },
});

const escapeFenceHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

interface BodyCacheContext {
  readonly cache: ContentCache;
  readonly ensureShikiFor: (
    htmlSource: string,
    sourcePath: string,
    root: Root | undefined
  ) => Effect.Effect<void, ContentBuildError>;
  readonly loreTermsHash: (loreTerms: readonly LoreTermTarget[]) => string;
  readonly preparedCodeHash: string;
}

const computeBodyCacheKey = (
  source: string,
  sourcePath: string,
  routePath: string,
  targets: ReadonlyMap<string, string>,
  loreTerms: readonly LoreTermTarget[],
  bodyCache: BodyCacheContext
) =>
  digest(
    JSON.stringify([
      bodyCache.cache.salt,
      sourcePath,
      routePath,
      bodyCache.loreTermsHash(loreTerms),
      targets.size === 0
        ? []
        : [...targets.entries()].toSorted(([left], [right]) =>
            left.localeCompare(right)
          ),
      source.includes("<Code") ? bodyCache.preparedCodeHash : "",
      source,
    ])
  );

const prepareBodySource = (
  source: string,
  sourcePath: string,
  routePath: string,
  registry: ComponentRegistry
) => {
  const renderPrompt = source.includes("<CopyPrompt")
    ? renderPromptHtml
    : undefined;

  const context = { pagePath: routePath, sourcePath };

  const options =
    renderPrompt === undefined
      ? context
      : { ...context, renderCopyPrompt: renderPrompt };

  const root = isBrainSource(sourcePath)
    ? renderBrainDocument(source, "human", options, registry).root
    : undefined;

  const htmlSource =
    root === undefined
      ? deriveHtmlMarkdown(source, sourcePath, renderPrompt, registry)
      : source;

  return { htmlSource, root };
};

const lookupCachedBody = (
  cacheKey: string | undefined,
  bodyCache: BodyCacheContext | undefined
) => {
  const cached =
    cacheKey === undefined
      ? undefined
      : bodyCache?.cache.getCompiledBody(cacheKey);

  return cached === undefined
    ? undefined
    : {
        bodyHtml: cached.bodyHtml,
        linkedLoreRoutes: new Set(cached.linkedLoreRoutes),
        linkedLoreTerms: cached.linkedLoreTerms,
        unlinkedProse: cached.unlinkedProse,
      };
};

const storeCachedBody = (
  cacheKey: string | undefined,
  bodyCache: BodyCacheContext | undefined,
  result: {
    readonly bodyHtml: string;
    readonly linkedLoreRoutes: ReadonlySet<string>;
    readonly linkedLoreTerms: readonly {
      readonly target: string;
      readonly term: string;
    }[];
    readonly unlinkedProse: readonly UnlinkedProse[];
  }
) => {
  if (cacheKey !== undefined) {
    bodyCache?.cache.setCompiledBody(cacheKey, {
      bodyHtml: result.bodyHtml,
      linkedLoreRoutes: [...result.linkedLoreRoutes],
      linkedLoreTerms: result.linkedLoreTerms,
      unlinkedProse: result.unlinkedProse,
    });
  }
};

const compileMarkdownBody = Effect.fn("compileMarkdownBody")(
  function* compileMarkdownBody(
    source: string,
    sourcePath: string,
    highlighter: FenceHighlighter["Service"],
    targets: ReadonlyMap<string, string> = emptyTargets,
    loreTerms: readonly LoreTermTarget[] = [],
    routePath: string = sourcePath,
    registry: ComponentRegistry = defaultGraphRegistry,
    bodyCache?: BodyCacheContext
  ): Effect.fn.Return<
    {
      readonly bodyHtml: string;
      readonly unlinkedProse: readonly UnlinkedProse[];
      readonly linkedLoreRoutes: ReadonlySet<string>;
      readonly linkedLoreTerms: readonly {
        readonly target: string;
        readonly term: string;
      }[];
    },
    ContentBuildError,
    FileSystem.FileSystem | Path.Path
  > {
    const hasBlockRefs =
      registry.Ref !== defaultGraphRegistry.Ref &&
      extractBlockReferences(source).length > 0;

    const cacheKey =
      bodyCache === undefined || hasBlockRefs
        ? undefined
        : computeBodyCacheKey(
            source,
            sourcePath,
            routePath,
            targets,
            loreTerms,
            bodyCache
          );

    const cached = lookupCachedBody(cacheKey, bodyCache);

    if (cached !== undefined) {
      return cached;
    }

    const sourceLinks = hasBlockRefs
      ? yield* compileMarkdownBody(
          source,
          sourcePath,
          highlighter,
          targets,
          loreTerms,
          routePath,
          createComponentRegistry({
            ...defaultGraphRegistry,
            Code: registry.Code ?? codeComponent(new Map()),
          }),
          bodyCache
        )
      : undefined;

    const linkedLoreRoutes = new Set<string>();
    const linkedLoreTerms = new Map<string, string>();
    const unlinkedProse: UnlinkedProse[] = [];

    const { htmlSource, root } = prepareBodySource(
      source,
      sourcePath,
      routePath,
      registry
    );

    if (bodyCache !== undefined) {
      yield* bodyCache.ensureShikiFor(htmlSource, sourcePath, root);
    }

    const anchorPlugins = ["/lore/", "/systems/", "/skills/"].some((prefix) =>
      routePath.startsWith(prefix)
    )
      ? [paragraphAnchors(htmlSource, [], root)]
      : [];

    const bodyHtml = yield* Effect.try({
      catch: (cause) =>
        Schema.is(ContentBuildError)(cause)
          ? cause
          : buildError("markdown html", sourcePath, cause),
      try: () =>
        renderMarkdownHtml(htmlSource, {
          highlight: highlighter.render,
          rehypePlugins: [
            ...anchorPlugins,
            stableHeadingIds,
            responsiveTables,
            linkCodeSpans(targets),
            linkStackEntities,
            linkLoreTerms(
              loreTerms,
              routePath,
              linkedLoreRoutes,
              12,
              linkedLoreTerms
            ),
            collectUnlinkedProse(unlinkedProse),
            dropOffSiteImages,
          ],
          root,
          sourcePath,
        }),
    });

    const result = {
      bodyHtml,
      linkedLoreRoutes: sourceLinks?.linkedLoreRoutes ?? linkedLoreRoutes,
      linkedLoreTerms:
        sourceLinks?.linkedLoreTerms ??
        [...linkedLoreTerms].map(([target, term]) => ({
          target,
          term,
        })),
      unlinkedProse: sourceLinks?.unlinkedProse ?? unlinkedProse,
    };

    storeCachedBody(cacheKey, bodyCache, result);

    return result;
  }
);

const assertWovenLoreRoutes = (
  pages: readonly {
    readonly routes: ReadonlySet<string>;
    readonly sourcePath: string;
  }[],
  knownRoutes: ReadonlySet<string>
) => {
  for (const page of pages) {
    for (const route of page.routes) {
      if (!knownRoutes.has(route)) {
        throw buildError(
          `internal link ${route}`,
          page.sourcePath,
          violation(
            `resolves to unserved route ${route}.`,
            "Readers would follow the link to a 404.",
            `change the link to a published route, or publish a page at \`${route}\`.`
          )
        );
      }
    }
  }
};

const validateLoreTermClaims = (
  pages: Parameters<typeof assertLoreTerms>[0],
  sourcePath: string
) =>
  Effect.try({
    catch: (cause) =>
      Schema.is(ContentBuildError)(cause)
        ? cause
        : buildError("lore terms", sourcePath, cause),
    try: () => {
      assertLoreTerms(pages);
    },
  });

const renderDocument = Effect.fn("renderDocument")(function* renderDocument(
  props: DocumentProps,
  sourcePath: string
) {
  const rendered = renderDocumentShell({
    ...props,
    agentPointerHtml: agentPointerHumanHtml,
    bodyHtml: `${countHtmlElements(props.bodyHtml, "h1") > 0 ? props.bodyHtml : `<h1>${escapeHtml(props.breadcrumbName ?? props.title)}</h1>${props.bodyHtml}`}${props.contentDates?.dateModified === undefined ? "" : `<p>Content updated <time datetime="${props.contentDates.dateModified}">${props.contentDates.dateModified}</time>.</p>`}`,
  });

  const document = `<!doctype html>
<html lang="en">
<head>${rendered.head}${props.noindex === true ? "" : structuredData({ dates: props.contentDates ?? {}, description: props.description, origin: props.origin, path: props.path, title: props.breadcrumbName ?? props.title })}</head>
<body>${props.path === "/tokenmaxx" ? "" : `<!-- ${agentPointerHtml} -->`}${rendered.body}</body>
</html>`;

  if (
    countHtmlElements(
      `<!doctype html><html><head>${rendered.head}</head><body>${rendered.body}</body></html>`,
      "script"
    ) > 0
  ) {
    return yield* new ContentBuildError({
      cause: violation(
        "Static documents must not contain client scripts.",
        "Static pages ship as plain HTML so they render without JavaScript.",
        "remove the `<script>` from the page or its component, and put interactive code in `apps/web`."
      ),
      sourcePath,
      stage: "document render",
    });
  }

  yield* Effect.try({
    catch: (cause) => buildError("document title", sourcePath, cause),
    try: () => {
      assertDocumentTitle(document, sourcePath);
    },
  });

  return document;
});

const entryList = (
  resources: readonly {
    readonly description: string;
    readonly routePath: string;
    readonly title?: string;
    readonly name?: string;
  }[],
  includeDescriptions = true
) =>
  resources
    .map(
      (resource) =>
        `- [${resource.title ?? resource.name ?? resource.routePath}](${resource.routePath})${includeDescriptions ? ` — ${resource.description}` : ""}`
    )
    .join("\n");

const sourceLiteral = (value: Schema.Json) =>
  JSON.stringify(value, null, 2).replaceAll(
    "@effect-diagnostics",
    "\\u0040effect-diagnostics"
  );

const PackageDependencies = Schema.Record(Schema.String, Schema.String);

const PackageJson = Schema.Struct({
  dependencies: Schema.optional(PackageDependencies),
  devDependencies: Schema.optional(PackageDependencies),
  name: Schema.optional(Schema.String),
  optionalDependencies: Schema.optional(PackageDependencies),
  peerDependencies: Schema.optional(PackageDependencies),
});

const skillGroups = [
  {
    names: ["rat-stack-mode", "use-a-prompt", "durability", "rat-swag"],
    title: "Start here",
  },
  {
    names: ["learn", "learn-rat-stack", "learn-alchemy", "find-peers"],
    title: "See how the pieces fit",
  },
  {
    names: [
      "add-a-capability",
      "add-a-lifecycle-machine",
      "model-a-protocol",
      "add-a-store",
      "add-a-feature-flag",
      "onboard-a-list",
      "query-design",
      "write-a-wiki-page",
    ],
    title: "Learn by building",
  },
  { names: ["keep-or-cut", "uncomplect"], title: "Choose what you keep" },
  { names: ["gardener", "security-audit"], title: "Keep the fence sharp" },
  {
    names: [
      "ship",
      "profile-a-worker",
      "test-behaviour",
      "investigate-a-failure",
    ],
    title: "Ship with evidence",
  },
] as const;

const runDebtLintChunk = Effect.fn("runDebtLintChunk")(
  function* runDebtLintChunk(
    root: string,
    debtSourcePaths: readonly string[],
    chunkIndex: number,
    chunkCount: number,
    totalPathCount: number
  ) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

    const command = ChildProcess.make(
      process.execPath,
      [
        fileURLToPath(
          new URL("bin/oxlint", import.meta.resolve("oxlint/package.json"))
        ),
        "--config",
        "scripts/oxlint-debt-ledger.config.ts",
        "-A",
        "all",
        "-D",
        "rat-stack-debt/debt-ledger",
        "--format",
        "json",
        "--threads=4",
        "--no-ignore",
        ...debtSourcePaths,
      ],
      { cwd: root }
    );

    const output = yield* Effect.scoped(
      Effect.gen(function* runDebtLintProcess() {
        const handle = yield* spawner
          .spawn(command)
          .pipe(
            Effect.mapError((cause) => buildError("debt lint", "oxlint", cause))
          );

        const [json, stderr] = yield* Effect.all(
          [
            Stream.mkString(Stream.decodeText(handle.stdout)),
            Stream.mkString(Stream.decodeText(handle.stderr)),
          ],
          { concurrency: "unbounded" }
        ).pipe(
          Effect.mapError((cause) =>
            buildError("debt lint output", "oxlint", cause)
          )
        );

        const exitCode = yield* handle.exitCode.pipe(
          Effect.mapError((cause) =>
            buildError("debt lint exit", "oxlint", cause)
          )
        );

        return { exitCode, json, stderr };
      })
    );

    const stderrPreview = JSON.stringify(
      output.stderr.slice(0, 400)
    ).replaceAll("Fix:", "Fix\\u003a");

    const processContext = `Oxlint exited ${output.exitCode} for ${debtSourcePaths.length} debt source paths; chunk ${chunkIndex + 1}/${chunkCount} of ${totalPathCount} total paths; stdout ${output.json.trim().length === 0 ? "was empty" : "was nonempty"}; stderr: ${stderrPreview}.`;

    const processFix =
      "read the stderr preview, check the reported path count and generated directory segments excluded by `isDebtSourcePath` in `apps/site/scripts/content-lib.ts`, then reproduce with the affected chunk's paths using `node node_modules/oxlint/bin/oxlint --config scripts/oxlint-debt-ledger.config.ts -A all -D rat-stack-debt/debt-ledger --format json --no-ignore <paths>`.";

    if (
      (output.exitCode !== 0 && output.exitCode !== 1) ||
      output.json.trim().length === 0
    ) {
      return yield* buildError(
        "debt lint exit",
        "oxlint",
        violation(
          processContext,
          "The debt ledger needs JSON from a completed lint run, so a failed or empty run has no count.",
          processFix
        )
      );
    }

    const lint = yield* Effect.try({
      catch: (cause) =>
        Schema.is(ContentBuildError)(cause)
          ? cause
          : buildError("debt lint JSON", "oxlint", cause),
      try: () => parseDebtLintOutput(output.json),
    });

    if (lint.fileCount !== debtSourcePaths.length || lint.ruleCount !== 1) {
      return yield* buildError(
        "debt lint scope",
        "oxlint",
        violation(
          `Expected ${debtSourcePaths.length} files and one rule; oxlint checked ${lint.fileCount} files and ${lint.ruleCount} rules.`,
          "A ledger over the wrong files or rules reports the wrong debt.",
          "make `scripts/oxlint-debt-ledger.config.ts` enable only `rat-stack-debt/debt-ledger`, and keep `isDebtSourcePath` in `apps/site/scripts/content-lib.ts` matching its ignore patterns."
        )
      );
    }

    return lint;
  }
);

export const mergeDebtLintResults = Effect.fn("mergeDebtLintResults")(
  function* mergeDebtLintResults(
    results: readonly DebtLintResult[],
    expectedFileCount: number
  ) {
    const fileCount = results.reduce(
      (count, result) => count + result.fileCount,
      0
    );

    const ruleCount = results[0]?.ruleCount;

    if (
      fileCount !== expectedFileCount ||
      ruleCount !== 1 ||
      results.some((result) => result.ruleCount !== ruleCount)
    ) {
      return yield* buildError(
        "debt lint scope",
        "oxlint",
        violation(
          `Expected ${expectedFileCount} files and one rule across all chunks; merged ${fileCount} files with chunk rule counts ${JSON.stringify(results.map((result) => result.ruleCount))}.`,
          "An incomplete or inconsistent merge would publish the wrong debt count.",
          "check the chunk loop and result merge in `runDebtLint` in `apps/site/scripts/generate-content.ts` so every source path and the single debt rule are accounted for."
        )
      );
    }

    return {
      entries: results
        .flatMap((result) => result.entries)
        .toSorted(
          (left, right) =>
            left.file.localeCompare(right.file) ||
            left.line - right.line ||
            left.directive.localeCompare(right.directive)
        ),
      fileCount,
      ruleCount,
    } satisfies DebtLintResult;
  }
);

export const runDebtLint = Effect.fn("runDebtLint")(function* runDebtLint(
  root: string,
  debtSourcePaths: readonly string[],
  chunkSize?: number
) {
  if (debtSourcePaths.length === 0) {
    return yield* buildError(
      "debt lint scope",
      "oxlint",
      violation(
        "No debt source paths were found.",
        "An empty scan would publish a ledger that falsely reports no debt.",
        "check `isDebtSourcePath` in `apps/site/scripts/content-lib.ts` and the walk roots `apps`, `packages`, `scripts`, and `tools` in `apps/site/scripts/generate-content.ts`, then rerun `pnpm --filter @rat-stack/site run generate`."
      )
    );
  }

  const chunks = Arr.chunksOf(debtSourcePaths, chunkSize ?? 500);

  const results = yield* Effect.forEach(
    chunks.map((chunk, index) => ({ chunk, index })),
    ({ chunk, index }) =>
      runDebtLintChunk(
        root,
        chunk,
        index,
        chunks.length,
        debtSourcePaths.length
      ),
    { concurrency: 4 }
  );

  return yield* mergeDebtLintResults(results, debtSourcePaths.length);
});

const reportCodeDiagnostics = (diagnostics: readonly Diagnostics[]) =>
  Effect.forEach(
    diagnostics,
    (diagnostic: Diagnostics) =>
      Effect.logWarning(
        `${diagnostic.sourcePath}:${diagnostic.line} ${diagnostic.message}`
      ),
    { discard: true }
  );

const createCachedHelpers = (cache: ContentCache, preparedCodeHash: string) => {
  const loreTermsHashCache = new WeakMap<readonly LoreTermTarget[], string>();

  const loreTermsHash = (loreTerms: readonly LoreTermTarget[]) => {
    if (loreTerms.length === 0) {
      return "empty";
    }

    const existing = loreTermsHashCache.get(loreTerms);

    if (existing !== undefined) {
      return existing;
    }

    const computed = digest(JSON.stringify(loreTerms));
    loreTermsHashCache.set(loreTerms, computed);

    return computed;
  };

  const cachedDeriveAgent = (
    source: string,
    sourcePath: string,
    registry?: ComponentRegistry,
    registryTag = "default"
  ) => {
    if (
      registry !== undefined &&
      registry.Ref !== defaultGraphRegistry.Ref &&
      extractBlockReferences(source).length > 0
    ) {
      return deriveAgentMarkdown(source, sourcePath, registry);
    }

    const key = digest(
      `${cache.salt}\0${registryTag}\0${sourcePath}\0${source.includes("<Code") ? preparedCodeHash : ""}\0${source}`
    );

    const hit = cache.getDeriveAgent(key);

    if (hit !== undefined) {
      return hit;
    }

    const rendered = deriveAgentMarkdown(source, sourcePath, registry);
    cache.setDeriveAgent(key, rendered);

    return rendered;
  };

  const cachedAgentPage = (
    markdown: string,
    routePath: string,
    title: string
  ) => {
    const key = digest(`${cache.salt}\0${routePath}\0${title}\0${markdown}`);
    const hit = cache.getAgentPage(key);

    if (hit !== undefined) {
      return hit;
    }

    const rendered = renderAgentPage(markdown, routePath, title);
    cache.setAgentPage(key, rendered);

    return rendered;
  };

  const cachedWikiProse = (file: string, source: string) => {
    const key = digest(`${cache.salt}\0${file}\0${source}`);
    const hit = cache.getWikiWarnings(key);

    if (hit !== undefined) {
      return hit;
    }

    const warnings = wikiProseWarnings(file, source);
    cache.setWikiWarnings(key, warnings);

    return warnings;
  };

  const cachedCodeSpans = (text: string) => {
    const key = digest(`${cache.salt}\0${text}`);
    const hit = cache.getCodeSpans(key);

    if (hit !== undefined) {
      return hit;
    }

    const spans = codeSpans(text);
    cache.setCodeSpans(key, spans);

    return spans;
  };

  return {
    cachedAgentPage,
    cachedCodeSpans,
    cachedDeriveAgent,
    cachedWikiProse,
    loreTermsHash,
  };
};

const createLazyHighlighter = (cache: ContentCache, scope: Scope.Scope) => {
  let shikiContext: Context.Context<Highlighter | FenceHighlighter> | undefined;

  const ensureShiki = Effect.fnUntraced(function* ensureShiki() {
    if (shikiContext !== undefined) {
      return shikiContext;
    }

    shikiContext = yield* Layer.buildWithScope(shikiLayer(), scope).pipe(
      Effect.mapError((cause) => buildError("shiki", "shiki", cause))
    );

    return shikiContext;
  });

  const fenceHighlightKey = (
    source: string,
    language: string | null | undefined
  ) => digest(`${cache.salt}\0${language ?? ""}\0${source}`);

  const needsShiki = (
    htmlSource: string,
    sourcePath: string,
    rootNode: Root | undefined
  ) => {
    if (rootNode !== undefined) {
      let missing = false;
      visitContentNodes(rootNode, (node) => {
        if (missing || node.type !== "code") {
          return;
        }

        if (
          normalizeCodeLanguage(node.lang ?? "") !== "text" &&
          cache.getFenceHighlight(fenceHighlightKey(node.value, node.lang)) ===
            undefined
        ) {
          missing = true;
        }
      });

      return missing;
    }

    if (!htmlSource.includes("```") && !htmlSource.includes("~~~")) {
      return false;
    }

    return collectCodeFences(htmlSource, sourcePath).some(
      (fence) =>
        normalizeCodeLanguage(fence.lang ?? "") !== "text" &&
        cache.getFenceHighlight(fenceHighlightKey(fence.value, fence.lang)) ===
          undefined
    );
  };

  const ensureShikiFor = Effect.fnUntraced(function* ensureShikiFor(
    htmlSource: string,
    sourcePath: string,
    rootNode: Root | undefined
  ) {
    if (
      shikiContext === undefined &&
      needsShiki(htmlSource, sourcePath, rootNode)
    ) {
      yield* ensureShiki();
    }
  });

  const highlighter = FenceHighlighter.of({
    render: (source, language) => {
      if (normalizeCodeLanguage(language ?? "") === "text") {
        return `<pre><code>${escapeFenceHtml(source)}</code></pre>`;
      }

      const key = fenceHighlightKey(source, language);
      const cached = cache.getFenceHighlight(key);

      if (cached !== undefined) {
        return cached;
      }

      if (shikiContext === undefined) {
        throw buildError(
          "shiki",
          "shiki",
          new Error("Highlighter was not initialized before rendering code")
        );
      }

      const rendered = Context.get(shikiContext, FenceHighlighter).render(
        source,
        language
      );

      cache.setFenceHighlight(key, rendered);

      return rendered;
    },
  });

  return { ensureShiki, ensureShikiFor, highlighter };
};

const runCachedDebtLint = Effect.fnUntraced(function* runCachedDebtLint(
  root: string,
  debtSourcePaths: readonly string[],
  cache: ContentCache
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const debtInputHashes = yield* Effect.forEach(
    debtSourcePaths,
    (sourcePath) =>
      fileSystem.readFileString(path.join(root, sourcePath)).pipe(
        Effect.map((content) => `${sourcePath}\0${digest(content)}`),
        Effect.mapError((cause) => buildError("read", sourcePath, cause))
      ),
    { concurrency: 64 }
  );

  const debtLintKey = digest(`${cache.salt}\0${debtInputHashes.join("\n")}`);
  const cached = cache.getDebtLint(debtLintKey);

  if (cached !== undefined) {
    return cached;
  }

  const fresh = yield* runDebtLint(root, debtSourcePaths);
  cache.setDebtLint(debtLintKey, fresh);

  return fresh;
});

const buildCachedBlockIndex = Effect.fnUntraced(function* buildCachedBlockIndex(
  skillTexts: readonly {
    readonly name: string;
    readonly rawText: string;
    readonly routePath: string;
    readonly sourcePath: string;
  }[],
  loreTexts: readonly {
    readonly rawText: string;
    readonly routePath: string;
    readonly sourcePath: string;
    readonly title: string;
  }[],
  blockIndexRegistry: ComponentRegistry,
  cache: ContentCache,
  preparedCodeHash: string
) {
  const referencedBlockRoutes = new Set(
    [...skillTexts, ...loreTexts].flatMap((page) =>
      extractBlockReferences(page.rawText).map((reference) => reference.page)
    )
  );

  const blockKeys = new Map<string, string>();

  const blockIndex = yield* buildBlockIndex([
    ...skillTexts.map((skill) => {
      const key = digest(
        `${cache.salt}\0skill\0${skill.routePath}\0${skill.sourcePath}\0${skill.rawText.includes("<Code") ? preparedCodeHash : ""}\0${skill.rawText}`
      );

      blockKeys.set(skill.routePath, key);

      const cachedBlocks = referencedBlockRoutes.has(skill.routePath)
        ? undefined
        : cache.getBlocks(key);

      return cachedBlocks === undefined
        ? {
            ...skill,
            rawText: deriveHtmlMarkdown(
              skill.rawText,
              skill.sourcePath,
              undefined,
              blockIndexRegistry
            ),
            title: skill.name,
          }
        : {
            ...skill,
            cachedBlocks,
            title: skill.name,
          };
    }),
    ...loreTexts.map((lore) => {
      const key = digest(
        `${cache.salt}\0lore\0${lore.routePath}\0${lore.sourcePath}\0${lore.rawText.includes("<Code") ? preparedCodeHash : ""}\0${lore.rawText}`
      );

      blockKeys.set(lore.routePath, key);

      const cachedBlocks = referencedBlockRoutes.has(lore.routePath)
        ? undefined
        : cache.getBlocks(key);

      return cachedBlocks === undefined
        ? {
            ...lore,
            root: renderBrainDocument(
              lore.rawText,
              "human",
              {
                pagePath: lore.routePath,
                sourcePath: lore.sourcePath,
              },
              blockIndexRegistry
            ).root,
          }
        : {
            ...lore,
            cachedBlocks,
          };
    }),
  ]);

  for (const [routePath, entry] of blockIndex) {
    const key = blockKeys.get(routePath);

    if (key !== undefined && cache.getBlocks(key) === undefined) {
      cache.setBlocks(key, entry.blocks);
    }
  }

  return blockIndex;
});

const SnapshotQueriesSchema = Schema.fromJsonString(
  Schema.Struct({
    queries: Schema.Record(Schema.String, Schema.String),
  })
);

const loadCachedPreparedCode = Effect.fnUntraced(
  function* loadCachedPreparedCode(
    root: string,
    regenerate: boolean,
    snapshot: Effect.Success<ReturnType<typeof openGitSnapshot>>,
    fences: readonly Effect.Success<
      ReturnType<typeof collectBuildFences>
    >[number][],
    cache: ContentCache,
    ensureShiki: () => Effect.Effect<
      Context.Context<Highlighter | FenceHighlighter>,
      ContentBuildError
    >
  ) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const snapshotQueries = yield* fileSystem
      .readFileString(path.join(root, ".brain/data/git-snapshot.json"))
      .pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(SnapshotQueriesSchema)),
        Effect.map((decoded) => decoded.queries),
        Effect.orElseSucceed((): Readonly<Record<string, string>> => ({}))
      );

    const parsedRequests = yield* Effect.forEach(
      fences,
      (fence) =>
        parseCodeRequest(fence.node, fence.sourcePath).pipe(Effect.option),
      { concurrency: "unbounded" }
    );

    const headTargets = [
      ...new Map(
        parsedRequests.flatMap((entry) =>
          Option.isSome(entry) && entry.value.reference
            ? [
                [
                  `${entry.value.repo}\0${entry.value.path}`,
                  { path: entry.value.path, repo: entry.value.repo },
                ] as const,
              ]
            : []
        )
      ).values(),
    ].toSorted(
      (left, right) =>
        left.repo.localeCompare(right.repo) ||
        left.path.localeCompare(right.path)
    );

    const headFingerprints = yield* Effect.forEach(
      headTargets,
      (target) =>
        snapshot.resolve(target.repo, "HEAD", target.path).pipe(
          Effect.map(
            (source) => `${target.repo}\0${target.path}\0${digest(source)}`
          ),
          Effect.orElseSucceed(() => `${target.repo}\0${target.path}\0missing`)
        ),
      { concurrency: 16 }
    );

    const preparedCodeKey = digest(
      JSON.stringify([cache.salt, headFingerprints, snapshotQueries, fences])
    );

    const cached = regenerate
      ? undefined
      : cache.getPreparedCode(preparedCodeKey);

    if (cached !== undefined) {
      const preparedCodeHash = digest(
        JSON.stringify([...cached.snippets.entries()])
      );

      return { preparedCode: cached, preparedCodeHash };
    }

    const ctx = yield* ensureShiki();

    const fresh = yield* prepareCode(fences).pipe(
      Effect.provide(Layer.provideMerge(Drift.layer, snapshot.sourceLayer)),
      Effect.provide(ctx)
    );

    cache.setPreparedCode(preparedCodeKey, fresh.diagnostics, fresh.snippets);

    const preparedCodeHash = digest(
      JSON.stringify([...fresh.snippets.entries()])
    );

    return { preparedCode: fresh, preparedCodeHash };
  }
);

const program = Effect.gen(function* generateContent() {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dirname, "../../..");

  const output = path.join(root, "apps/site/src/bundled-content.generated.ts");

  const scope = yield* Effect.scope;
  const cache = yield* openContentCache(root, digest);

  const { ensureShiki, ensureShikiFor, highlighter } = createLazyHighlighter(
    cache,
    scope
  );

  const readText = (sourcePath: string) =>
    fileSystem
      .readFileString(path.join(root, sourcePath))
      .pipe(Effect.mapError((cause) => buildError("read", sourcePath, cause)));

  const learnCoverageText = yield* readText(".brain/data/learn-coverage.json");

  const learnCoverage = yield* Schema.decodeEffect(
    Schema.fromJsonString(Schema.Array(Schema.String))
  )(learnCoverageText);

  const regenerateGitSnapshot = process.argv.includes("--git-snapshot");

  const snapshot = yield* openGitSnapshot(root, regenerateGitSnapshot);

  const codeFencesCache = {
    get: (sourcePath: string, source: string) =>
      cache.getCodeFences(digest(`${cache.salt}\0${sourcePath}\0${source}`)),
    set: (
      sourcePath: string,
      source: string,
      nodes: readonly Effect.Success<
        ReturnType<typeof collectBuildFences>
      >[number]["node"][]
    ) => {
      cache.setCodeFences(
        digest(`${cache.salt}\0${sourcePath}\0${source}`),
        nodes
      );
    },
  };

  const fences = yield* collectBuildFences(root, codeFencesCache);

  yield* snapshot.verifyFences(fences);

  const { preparedCode, preparedCodeHash } = yield* loadCachedPreparedCode(
    root,
    regenerateGitSnapshot,
    snapshot,
    fences,
    cache,
    ensureShiki
  );

  const {
    cachedAgentPage,
    cachedCodeSpans,
    cachedDeriveAgent,
    cachedWikiProse,
    loreTermsHash,
  } = createCachedHelpers(cache, preparedCodeHash);

  const bodyCache: BodyCacheContext = {
    cache,
    ensureShikiFor,
    loreTermsHash,
    preparedCodeHash,
  };

  yield* reportCodeDiagnostics(preparedCode.diagnostics);

  const Code = codeComponent(preparedCode.snippets);

  const blockIndexRegistry = createComponentRegistry({
    Code,
    Ref: refIndexComponent,
  });

  const graphRegistry = createComponentRegistry({
    Code,
    Ref: { agent: () => [], human: () => [] },
  });

  const directoryNames = (directory: string, entries: readonly string[]) =>
    Effect.forEach(
      entries,
      (entry) =>
        fileSystem.stat(path.join(root, directory, entry)).pipe(
          Effect.mapError((cause) =>
            buildError("stat directory", `${directory}/${entry}`, cause)
          ),
          Effect.map((info) => (info.type === "Directory" ? entry : undefined))
        ),
      { concurrency: "unbounded" }
    ).pipe(
      Effect.map((results) =>
        results.filter((entry): entry is string => entry !== undefined)
      )
    );

  const sourceFilesIn: (
    directory: string
  ) => Effect.Effect<readonly string[], ContentBuildError> = Effect.fnUntraced(
    function* run(directory) {
      const entries = yield* fileSystem
        .readDirectory(path.join(root, directory))
        .pipe(
          Effect.mapError((cause) =>
            buildError("read directory", directory, cause)
          )
        );

      const directories = yield* directoryNames(directory, entries);
      const directorySet = new Set(directories);

      const files = entries
        .filter(
          (entry) =>
            !directorySet.has(entry) &&
            isDebtSourcePath(`${directory}/${entry}`)
        )
        .map((entry) => `${directory}/${entry}`);

      const children = yield* Effect.forEach(
        directories.filter((entry) =>
          isDebtSourcePath(`${directory}/${entry}/source.ts`)
        ),
        (entry) => sourceFilesIn(`${directory}/${entry}`),
        { concurrency: "unbounded" }
      );

      return [...files, ...children.flat()];
    }
  );

  const stylesheet = yield* readText("apps/site/src/rat.css");

  const readOgFont = (asset: URL) =>
    fileSystem.readFile(fileURLToPath(asset)).pipe(
      Effect.mapError((cause) => buildError("og image", asset.pathname, cause)),
      Effect.map((bytes) => Buffer.from(bytes))
    );

  const emojiSvg = cleanOgEmoji(
    yield* readText(path.relative(root, fileURLToPath(ogAssets.emoji)))
  );

  const regularFont = yield* readOgFont(ogAssets.regular);
  const boldFont = yield* readOgFont(ogAssets.bold);

  const peerSourcePath = yield* resolveSourcePath(
    root,
    ".brain/resources/peers.svx"
  );

  const peerDataPath = ".brain/data/peers.json";

  const peerInputs = yield* Effect.all({
    core: readText("packages/core/package.json"),
    data: readText(peerDataPath),
    infra: readText("apps/infra/package.json"),
    root: readText("package.json"),
    template: readText(peerSourcePath),
  });

  const peerRows = yield* Schema.decodeEffect(Schema.fromJsonString(PeerRows))(
    peerInputs.data
  ).pipe(
    Effect.mapError((cause) => buildError("peers decode", peerDataPath, cause))
  );

  const peersMarkdown = yield* Effect.try({
    catch: (cause) => buildError("peers render", peerDataPath, cause),
    try: () =>
      renderPeers(
        peerInputs.template,
        peerRows,
        peerPins(peerInputs.root, peerInputs.infra, peerInputs.core)
      ),
  });

  const workshop = yield* buildWorkshop(root);
  const helpGuide = yield* buildHelpGuide(root);

  const cafeData = yield* Effect.all({
    news: readText(cafeNewsFile),
    people: readText(cafePeopleFile),
    projects: readText(cafeProjectsFile),
  }).pipe(Effect.flatMap(decodeCafeData));

  const cafeDirectory = CafeDirectory.layer(cafeData);

  yield* Effect.forEach(
    unlistedAuthors(cafeData.people, cafeData.news),
    ({ author, rows }) =>
      Effect.logWarning(
        `${cafePeopleFile}: ${author} has ${rows} /news rows and no all stars entry; add a profile with entry naming its basis (.brain/areas/all-stars.svx)`
      ),
    { discard: true }
  );

  const allStarsList = yield* listPeople.handler({ limit: 100 }).pipe(
    Effect.provide(cafeDirectory),
    Effect.mapError((cause) => buildError("listPeople", cafePeopleFile, cause))
  );

  const allStarsProfiles = yield* Effect.forEach(
    (person: (typeof allStarsList.people)[number]) =>
      readPerson.handler({ id: person.id }).pipe(
        Effect.provide(cafeDirectory),
        Effect.mapError((cause) =>
          buildError("readPerson", cafePeopleFile, cause)
        )
      )
  )(allStarsList.people);

  const avatarImages = yield* Effect.forEach(
    (profile: (typeof allStarsProfiles)[number]) => {
      const sourcePath = `apps/site/content${profile.avatar.path}`;

      return fileSystem.readFile(path.join(root, sourcePath)).pipe(
        Effect.mapError((cause) =>
          buildError(
            `avatar for ${profile.id}; fetch ${profile.avatar.source} once and save it at`,
            sourcePath,
            cause
          )
        ),
        Effect.map((bytes) => ({
          base64: Buffer.from(bytes).toString("base64"),
          path: profile.avatar.path,
        }))
      );
    }
  )(allStarsProfiles);

  const allStarsIndexText = cachedAgentPage(
    allStarsIndexMarkdown(allStarsList),
    "/all-stars",
    allStarsCopy.heading
  );

  const allStarsPages = allStarsProfiles.map((profile) => {
    const source = allStarsProfileMarkdown(profile);

    return {
      profile,
      source,
      text: cachedAgentPage(
        allStarsProfileMarkdown(profile, "agent"),
        profile.route,
        profile.name
      ),
    };
  });

  const encodedCafeData = yield* Schema.encodeEffect(CafeData)(cafeData).pipe(
    Effect.mapError((cause) => buildError("cafe encode", cafeNewsFile, cause))
  );

  const newsTitle = newestNewsTitle(cafeData.news);
  const newsCalloutHtml = renderNewsCallout(newsTitle);

  const withNewsCallout = (markdown: string, routePath: string) =>
    withNewsPointer(markdown, routePath, newsTitle);

  const cafeNewsPages = [
    {
      ...newsOrder.rank,
      description: newsCopy.description,
      heading: newsCopy.heading,
      sort: "rank",
    },
    { ...newsOrder.newest, sort: "newest" },
  ] as const;

  const cafeNewsSources = cafeNewsPages.map((page) => {
    const source = cafeNewsMarkdown(cafeData, allStarsList, page.sort);

    return {
      ...page,
      source,
      text: cachedAgentPage(source, page.href, page.heading),
    };
  });

  const cafeDirectorySource = cafeDirectoryMarkdown(cafeData);

  const cafeDirectoryText = cachedAgentPage(
    cafeDirectorySource,
    "/directory",
    directoryCopy.heading
  );

  const tubeData = yield* readText(tubeDataPath).pipe(
    Effect.flatMap((text) =>
      decodeTubeData(text).pipe(Effect.mapError(tubeBuildError))
    )
  );

  const tubePages = tubePageVideos(tubeData);
  yield* Effect.forEach(
    tubePages,
    (video) =>
      Effect.forEach(
        cachedWikiProse(
          `${tubeDataPath} video ${video.id}`,
          [
            ...(video.page?.summary ?? []),
            ...(video.page?.sections.map((section) => section.note) ?? []),
          ].join("\n\n")
        ),
        (warning) => Effect.logWarning(wikiProseWarningText(warning)),
        { discard: true }
      ),
    { discard: true }
  );

  const tubeSource = tubeMarkdown(tubeData);

  const homeFeatured = homeFeaturedMarkdown(
    cafeData,
    tubeData.videos,
    originToken
  );

  const tubeText = cachedAgentPage(tubeSource, tubeRoutePath, tubeCopy.heading);

  const searchPageText = [
    `# ${searchCopy.heading}`,
    "",
    `${searchCopy.intro} Add a query to the URL to open its matches, for example \`/search?q=cartridge\`.`,
    "",
    "In a browser, search runs on the page. Requested as Markdown, `/search?q=` returns the matches from the same `search` capability. Agents and scripts can also call it directly:",
    "",
    "- the `search` and `read` tools on the [MCP server](/mcp)",
    "- `/api/search` and `/api/read` in the [HTTP API](/openapi.json)",
    "- the [agent guide](/llms.txt) for everything else",
    "",
  ].join("\n");

  const lawTexts: readonly PublicSpec[] = yield* Effect.forEach(
    lawSpecs,
    Effect.fnUntraced(function* readLawSpec(spec) {
      const sourcePath = yield* resolveSourcePath(root, spec.sourcePath);

      const rawText =
        sourcePath === peerSourcePath
          ? peersMarkdown
          : yield* readText(sourcePath);

      return {
        ...spec,
        sourcePath,
        rawText,
        text: cachedDeriveAgent(rawText, sourcePath, graphRegistry, "graph"),
      };
    }),
    { concurrency: "unbounded" }
  );

  const sourceDirectories = yield* Effect.forEach(
    ["apps", "packages", "scripts", "tools"],
    sourceFilesIn,
    { concurrency: "unbounded" }
  );

  const rootEntries = yield* fileSystem
    .readDirectory(root)
    .pipe(Effect.mapError((cause) => buildError("read directory", ".", cause)));

  const debtSourcePaths = [
    ...sourceDirectories.flat(),
    ...rootEntries
      .filter((entry) => /^[^/]+\.config\.ts$/u.test(entry))
      .map((entry) => entry),
  ]
    .filter(isDebtSourcePath)
    .toSorted();

  const debtLint = yield* runCachedDebtLint(root, debtSourcePaths, cache);

  const debtMarkdown = debtLedgerMarkdown(debtLint.entries);

  const packageDirectoryGroups = yield* Effect.forEach(
    ["apps", "packages"],
    (directory) =>
      Effect.gen(function* findPackageFiles() {
        const entries = yield* fileSystem
          .readDirectory(path.join(root, directory))
          .pipe(
            Effect.mapError((cause) =>
              buildError("read directory", directory, cause)
            )
          );

        const directories = yield* directoryNames(directory, entries);

        const manifests = yield* Effect.forEach(
          directories.map((entry) => `${directory}/${entry}/package.json`),
          (sourcePath) =>
            fileSystem.exists(path.join(root, sourcePath)).pipe(
              Effect.mapError((cause) =>
                buildError("stat package manifest", sourcePath, cause)
              ),
              Effect.map((exists) => (exists ? sourcePath : undefined))
            ),
          { concurrency: "unbounded" }
        );

        return manifests.filter(
          (sourcePath): sourcePath is string => sourcePath !== undefined
        );
      }),
    { concurrency: "unbounded" }
  );

  const packagePaths = [
    "package.json",
    ...packageDirectoryGroups.flat(),
  ].toSorted();

  const packagePins = yield* Effect.forEach(
    packagePaths,
    (sourcePath) =>
      Effect.gen(function* readPackagePins() {
        const packageText = yield* readText(sourcePath);

        const json = yield* Schema.decodeEffect(
          Schema.fromJsonString(PackageJson)
        )(packageText).pipe(
          Effect.mapError((cause) =>
            buildError("package JSON decode", sourcePath, cause)
          )
        );

        const dependencies = [
          ...Object.entries(json.dependencies ?? {}).map(([name, version]) => ({
            kind: "dependency",
            name,
            version,
          })),
          ...Object.entries(json.devDependencies ?? {}).map(
            ([name, version]) => ({ kind: "devDependency", name, version })
          ),
          ...Object.entries(json.optionalDependencies ?? {}).map(
            ([name, version]) => ({ kind: "optionalDependency", name, version })
          ),
          ...Object.entries(json.peerDependencies ?? {}).map(
            ([name, version]) => ({ kind: "peerDependency", name, version })
          ),
        ].toSorted((left, right) => left.name.localeCompare(right.name));

        return {
          dependencies,
          name: json.name ?? sourcePath,
          sourcePath,
        };
      }),
    { concurrency: "unbounded" }
  );

  const pinsText = [
    "# Workspace pins",
    "",
    "Generated from every workspace `package.json`. The package files remain the source of truth.",
    "",
    ...packagePins.flatMap((workspace) => [
      `## ${workspace.name}`,
      "",
      `Source: \`${workspace.sourcePath}\``,
      "",
      ...workspace.dependencies.map(
        (dependency) =>
          `- **\`${dependency.name}\`**: ${dependency.kind}, version \`${dependency.version}\`.`
      ),
      "",
    ]),
  ].join("\n");

  const publicSpecsForLog = (logText: string): readonly PublicSpec[] => [
    ...lawTexts.slice(0, 4),
    {
      description: `Exact dependency version pins for every workspace package, including ${pinnedPackageNames(packagePins, 6).join(", ")}.`,
      rawText: pinsText,
      routePath: "/pins.md",
      sourcePath: "workspace package.json files",
      text: pinsText,
      title: "Exact workspace dependency pins (pins.md)",
    },
    {
      description: "What changed in the files served here, newest first.",
      rawText: logText,
      routePath: "/log",
      sourcePath: "git history",
      text: logText,
      title: "Change log",
    },
    {
      description: "The generated change log as Markdown.",
      rawText: logText,
      routePath: "/log.md",
      sourcePath: "git history",
      text: logText,
      title: "Source change history (log.md)",
    },
    {
      description: "A source-linked count of repo-owned lint and type escapes.",
      rawText: debtMarkdown,
      routePath: "/debt.md",
      sourcePath: "repo source comments",
      text: debtMarkdown,
      title: "Lint and type escape ledger (debt.md)",
    },
    ...lawTexts.slice(4),
  ];

  const skillEntries = yield* fileSystem
    .readDirectory(path.join(root, "skills"))
    .pipe(
      Effect.mapError((cause) => buildError("read directory", "skills", cause))
    );

  const skillDirectories = (yield* directoryNames(
    "skills",
    skillEntries
  )).toSorted();

  const skillBundle = yield* portableSkills(root, skillDirectories);

  const { assets: securityAuditAssets, published: publishedSecurityAudit } =
    yield* securityAuditContent(skillBundle);

  const skillTexts = yield* Effect.forEach(
    skillDirectories,
    (directoryName) =>
      Effect.gen(function* readSkill() {
        const sourcePath = `skills/${directoryName}/SKILL.md`;

        const rawText =
          directoryName === "security-audit"
            ? publishedSecurityAudit
            : yield* readText(sourcePath);

        const text = cachedDeriveAgent(
          rawText,
          sourcePath,
          blockIndexRegistry,
          "blockIndex"
        );

        const name = yield* Effect.try({
          catch: (cause) => buildError("frontmatter", sourcePath, cause),
          try: () => frontmatterValue(text, sourcePath, "name"),
        });

        if (name !== directoryName) {
          return yield* new ContentBuildError({
            cause: violation(
              `Skill directory ${directoryName} does not match frontmatter name ${name}.`,
              "The skill's URL comes from its directory and its identity from its name, so they must agree.",
              `set \`name: ${directoryName}\` in \`skills/${directoryName}/SKILL.md\`, or rename the directory.`
            ),
            sourcePath,
            stage: "frontmatter",
          });
        }

        const description = yield* Effect.try({
          catch: (cause) => buildError("frontmatter", sourcePath, cause),
          try: () => frontmatterValue(text, sourcePath, "description"),
        });

        const routePath = `/skills/${name}` as const;

        return { description, name, rawText, routePath, sourcePath, text };
      }),
    { concurrency: "unbounded" }
  );

  yield* Effect.try({
    catch: (cause) =>
      Schema.is(ContentBuildError)(cause)
        ? cause
        : buildError("skill grouping", "skills", cause),
    try: () => {
      assertSkillGroups(
        skillTexts.map((skill) => skill.name),
        skillGroups
      );
    },
  });

  const promptDirectory = ".brain/resources/prompts";

  const promptEntries = yield* fileSystem.readDirectory(
    path.join(root, promptDirectory)
  );

  const promptFiles = yield* listBrainSources(promptEntries, promptDirectory);

  const promptDocuments = yield* Effect.forEach(
    Effect.fn(function* readPromptSource(filename: string) {
      const sourcePath = `${promptDirectory}/${filename}`;
      const rawText = yield* readText(sourcePath);

      return {
        rawText,
        slug: filename.slice(0, filename.lastIndexOf(".")),
        sourcePath,
      };
    })
  )(promptFiles);

  const promptTexts = yield* validatePromptSources(promptDocuments);

  const loreDirectory = ".brain/resources/lore";

  const readLoreDirectory = Effect.fnUntraced(function* readLoreDirectory(
    directory: string
  ) {
    const entries = yield* fileSystem
      .readDirectory(path.join(root, directory))
      .pipe(
        Effect.mapError((cause) =>
          buildError("read directory", directory, cause)
        )
      );

    const files = yield* listBrainSources(entries, directory);

    return yield* Effect.forEach(
      files,
      (filename) =>
        Effect.gen(function* readLorePage() {
          const sourcePath = `${directory}/${filename}`;
          const rawText = yield* readText(sourcePath);

          const metadata = yield* Effect.try({
            catch: (cause) =>
              Schema.is(ContentBuildError)(cause)
                ? cause
                : buildError("frontmatter", sourcePath, cause),
            try: () => parseLorePage(sourcePath, rawText),
          });

          return {
            ...metadata,
            rawText,
            text: cachedDeriveAgent(
              rawText,
              sourcePath,
              blockIndexRegistry,
              "blockIndex"
            ),
          };
        }),
      { concurrency: "unbounded" }
    );
  });

  const loreTexts = (yield* Effect.forEach(
    [loreDirectory, SYSTEMS_DIRECTORY],
    readLoreDirectory
  )).flat();

  const proseWarnings = loreTexts.flatMap((page) =>
    cachedWikiProse(page.sourcePath, page.rawText)
  );

  for (const warning of proseWarnings) {
    yield* Effect.logWarning(wikiProseWarningText(warning));
  }

  yield* Effect.logInfo(`Wiki prose warnings: ${proseWarnings.length}`);

  const logText = dailyLogMarkdown(yield* snapshot.query(historyArgs), [
    ...lawTexts,
    ...skillTexts.map((skill) => ({ ...skill, title: skill.name })),
    ...loreTexts,
  ]);

  const publicSpecs = publicSpecsForLog(logText);

  const blockIndex = yield* buildCachedBlockIndex(
    skillTexts,
    loreTexts,
    blockIndexRegistry,
    cache,
    preparedCodeHash
  );

  yield* Effect.try({
    catch: (cause) =>
      Schema.is(ContentBuildError)(cause)
        ? cause
        : buildError("block reference", loreDirectory, cause),
    try: () => {
      validateBlockReferences([...skillTexts, ...loreTexts], blockIndex);
    },
  });

  const blockReferenceRegistry = createComponentRegistry({
    Code,
    Ref: createRefComponent(blockIndex),
  });

  const systemTexts = loreTexts.filter((lore) => lore.group === "system");

  yield* validateLoreTermClaims(loreTexts, loreDirectory);

  const loreTermIndex = loreTermTargets(loreTexts);
  const servedRoutes = new Map<string, string>();
  const titles = new Map<string, string>();

  const pageKinds = new Map<string, string>([
    ["/", "Home"],
    ["/skills", "Skill index"],
    ["/lore", "Lore index"],
    ["/systems", "Systems index"],
    ["/llms.txt", "Agent guide"],
    ["/llms-full.txt", "Full agent guide"],
    [trapRoutePath, "Generated page"],
  ]);

  titles.set("/", "Home");
  titles.set("/skills", "Learn the stack");
  titles.set("/lore", "Rat Stack lore");
  titles.set("/systems", "Rat Stack systems");
  titles.set("/llms.txt", "Agent guide");
  titles.set("/llms-full.txt", "Full agent guide");
  titles.set(trapRoutePath, "No verify");

  const registerSourceRoute = (sourcePath: string, routePath: string) => {
    servedRoutes.set(sourcePath, routePath);

    if (sourcePath.startsWith(".brain/") && sourcePath.endsWith(".mdfx")) {
      const legacy = `${sourcePath.slice(0, -5)}.svx`;

      if (!servedRoutes.has(legacy)) {
        servedRoutes.set(legacy, routePath);
      }
    }
  };

  for (const spec of publicSpecs) {
    registerSourceRoute(spec.sourcePath, spec.routePath);
    servedRoutes.set(spec.title, spec.routePath);
    titles.set(spec.routePath, spec.title);
    pageKinds.set(spec.routePath, "Source file");
  }

  for (const skill of skillTexts) {
    servedRoutes.set(skill.name, skill.routePath);
    titles.set(skill.routePath, skill.name);
    pageKinds.set(skill.routePath, "Skill");
  }

  for (const lore of loreTexts) {
    servedRoutes.set(lore.slug, lore.routePath);
    registerSourceRoute(lore.sourcePath, lore.routePath);
    titles.set(lore.routePath, lore.title);
    pageKinds.set(lore.routePath, sectionOf(lore.group).kind);
  }

  const loreMarkdownLinks = (routes: ReadonlySet<string>) =>
    [...routes]
      .map((route) => `- [${titles.get(route) ?? route}](${route})`)
      .join("\n");

  const appendLoreMarkdown = (text: string, routes: ReadonlySet<string>) => {
    const links = loreMarkdownLinks(routes);

    return links === ""
      ? text
      : `${text.trimEnd()}\n\n## Lore on this page\n\n${links}\n`;
  };

  const resolveTarget = (
    span: string,
    selfRoute: string
  ): Effect.Effect<Option.Option<string>> =>
    Effect.gen(function* resolveSpan() {
      const served = servedRoutes.get(span);

      if (served === selfRoute) {
        return Option.none();
      }

      if (served !== undefined) {
        return Option.some(served);
      }

      if (
        !repoPathToken.test(span) ||
        span.includes(".generated.") ||
        span.split("/").includes("node_modules")
      ) {
        return Option.none();
      }

      const relative = span.replace(/\/$/u, "");
      const absolute = path.join(root, relative);

      const exists = yield* fileSystem
        .exists(absolute)
        .pipe(Effect.orElseSucceed(() => false));

      if (!exists) {
        return Option.none();
      }

      const info = yield* fileSystem
        .stat(absolute)
        .pipe(Effect.orElseSucceed(() => null));

      const kind = info?.type === "Directory" ? "tree" : "blob";

      return Option.some(`${repoUrl}/${kind}/main/${relative}`);
    });

  const resolveTargets = (text: string, selfRoute: string) =>
    Effect.forEach(
      cachedCodeSpans(text),
      (span) =>
        resolveTarget(span, selfRoute).pipe(
          Effect.map((href) => ({ href, span }))
        ),
      { concurrency: "unbounded" }
    ).pipe(
      Effect.map((pairs) => {
        const targets = new Map<string, string>();

        for (const pair of pairs) {
          if (Option.isSome(pair.href)) {
            targets.set(pair.span, pair.href.value);
          }
        }

        return targets;
      })
    );

  const publicTargets = yield* Effect.forEach(
    publicSpecs,
    (spec) => resolveTargets(spec.text, spec.routePath),
    { concurrency: "unbounded" }
  );

  const skillTargets = yield* Effect.forEach(
    skillTexts,
    (skill) => resolveTargets(skill.text, skill.routePath),
    { concurrency: "unbounded" }
  );

  const loreCodeTargets = yield* Effect.forEach(
    loreTexts,
    (lore) => resolveTargets(lore.text, lore.routePath),
    { concurrency: "unbounded" }
  );

  const loreRoutes = new Set([
    "/lore",
    "/systems",
    "/skills",
    ...skillTexts.map((skill) => skill.routePath),
    ...loreTexts.map((lore) => lore.routePath),
  ]);

  const loreRoutesHash = digest([...loreRoutes].toSorted().join("\n"));

  const cachedLoreLinkTargets = (
    sourcePath: string,
    text: string
  ): readonly string[] => {
    const key = digest(
      `${cache.salt}\0${loreRoutesHash}\0${sourcePath}\0${text}`
    );

    const hit = cache.getLoreLinks(key);

    if (hit !== undefined) {
      return hit;
    }

    const found = [...loreLinkTargets(sourcePath, text, loreRoutes)];
    cache.setLoreLinks(key, found);

    return found;
  };

  const lorePageLinks = yield* Effect.forEach(
    loreTexts,
    (lore) =>
      Effect.try({
        catch: (cause) =>
          Schema.is(ContentBuildError)(cause)
            ? cause
            : buildError("lore link", lore.sourcePath, cause),
        try: () => cachedLoreLinkTargets(lore.sourcePath, lore.text),
      }),
    { concurrency: "unbounded" }
  );

  const linkTargetsBySource = new Map<string, Set<string>>();

  const recordLoreRoutes = (from: string, routes: Iterable<string>) => {
    const targets = linkTargetsBySource.get(from) ?? new Set<string>();

    for (const route of routes) {
      targets.add(route);
    }

    linkTargetsBySource.set(from, targets);
  };

  const recordLinks = (from: string, targets: ReadonlyMap<string, string>) => {
    recordLoreRoutes(
      from,
      [...targets.values()].filter((href) => href.startsWith("/"))
    );
  };

  for (const [index, spec] of publicSpecs.entries()) {
    recordLinks(spec.routePath, publicTargets[index] ?? emptyTargets);
  }

  for (const [index, skill] of skillTexts.entries()) {
    recordLinks(skill.routePath, skillTargets[index] ?? emptyTargets);
  }

  for (const [index, lore] of loreTexts.entries()) {
    recordLinks(lore.routePath, loreCodeTargets[index] ?? emptyTargets);

    recordLoreRoutes(lore.routePath, lorePageLinks[index] ?? []);
  }

  const readRevision = (sourcePath: string, revision = "HEAD") =>
    snapshot
      .query([
        "log",
        "-n",
        "1",
        "--date=short",
        "--format=%ad%x09%H",
        revision,
        "--",
        sourcePath,
      ])
      .pipe(
        Effect.map((line) => {
          const [date, hash] = line.trim().split("\t");

          return date === undefined || hash === undefined
            ? undefined
            : { date, hash, short: hash.slice(0, 7) };
        })
      );

  const lastChange = Effect.fnUntraced(function* lastChange(
    sourcePath: string
  ) {
    yield* snapshot.track(sourcePath);
    const current = yield* readRevision(sourcePath);

    if (!sourcePath.endsWith(".mdfx") || current === undefined) {
      return current;
    }

    const parent = brainRenameParent(
      yield* snapshot.query(brainChangeArgs(sourcePath))
    );

    return parent?.revision === `${current.hash}^`
      ? yield* readRevision(parent.sourcePath, parent.revision)
      : current;
  });

  const lastChanges = new Map<
    string,
    { date: string; hash: string; short: string }
  >();

  const trackedPaths = [
    ...publicSpecs.map((spec) => spec.sourcePath),
    ...skillTexts.map((skill) => skill.sourcePath),
    ...loreTexts.map((lore) => lore.sourcePath),
  ].filter((sourcePath) => !sourcePath.includes(" "));

  const changes = yield* Effect.forEach(
    trackedPaths,
    (sourcePath) =>
      lastChange(sourcePath).pipe(
        Effect.map((change) => ({ change, sourcePath }))
      ),
    { concurrency: "unbounded" }
  );

  for (const { change, sourcePath } of changes) {
    if (change !== undefined) {
      lastChanges.set(sourcePath, change);
    }
  }

  const lawBodies = yield* Effect.forEach(
    publicSpecs.map((spec, index) => ({
      spec,
      targets: publicTargets[index] ?? emptyTargets,
    })),
    ({ spec, targets }) =>
      Effect.gen(function* renderPublicBody() {
        const { bodyHtml, linkedLoreRoutes, linkedLoreTerms, unlinkedProse } =
          yield* compileMarkdownBody(
            spec.rawText,
            compileName(spec),
            highlighter,
            targets,
            loreTermIndex,
            spec.routePath,
            graphRegistry,
            bodyCache
          );

        return {
          bodyHtml,
          linkedLoreRoutes,
          linkedLoreTerms,
          spec: {
            ...spec,
            cleanText: spec.text,
            text: appendLoreMarkdown(spec.text, linkedLoreRoutes),
          },
          unlinkedProse,
        };
      }),
    { concurrency: "unbounded" }
  );

  const skillBodies = yield* Effect.forEach(
    skillTexts.map((skill, index) => ({
      skill,
      targets: skillTargets[index] ?? emptyTargets,
    })),
    ({ skill, targets }) =>
      Effect.gen(function* renderSkillBody() {
        const { bodyHtml, linkedLoreRoutes, linkedLoreTerms, unlinkedProse } =
          yield* compileMarkdownBody(
            skill.rawText,
            skill.sourcePath,
            highlighter,
            targets,
            loreTermIndex,
            skill.routePath,
            blockReferenceRegistry,
            bodyCache
          );

        const cleanText = cachedDeriveAgent(
          skill.rawText,
          skill.sourcePath,
          blockReferenceRegistry,
          "blockRef"
        );

        return {
          bodyHtml,
          linkedLoreRoutes,
          linkedLoreTerms,
          skill: {
            ...skill,
            cleanText,
            text: appendLoreMarkdown(cleanText, linkedLoreRoutes),
          },
          unlinkedProse,
        };
      }),
    { concurrency: "unbounded" }
  );

  const loreBodies = yield* Effect.forEach(
    loreTexts.map((lore, index) => ({
      lore,
      targets: loreCodeTargets[index] ?? emptyTargets,
    })),
    ({ lore, targets }) =>
      Effect.gen(function* renderLoreBody() {
        const { bodyHtml, linkedLoreRoutes, linkedLoreTerms, unlinkedProse } =
          yield* compileMarkdownBody(
            lore.rawText,
            lore.sourcePath,
            highlighter,
            targets,
            loreTermIndex,
            lore.routePath,
            blockReferenceRegistry,
            bodyCache
          );

        const bibliography = renderBibliography(lore.bibliography);

        const cleanText = `${withMarkdownTitle(cachedDeriveAgent(lore.rawText, lore.sourcePath, blockReferenceRegistry, "blockRef"), lore.title, bodyHtml)}${bibliography.markdown}`;

        return {
          bodyHtml: `${bodyHtml}${bibliography.html}`,
          linkedLoreRoutes,
          linkedLoreTerms,
          lore: {
            ...lore,
            cleanText,
            text: appendLoreMarkdown(cleanText, linkedLoreRoutes),
          },
          unlinkedProse,
        };
      }),
    { concurrency: "unbounded" }
  );

  const loreIndexSourceMarkdown = [
    "# Rat Stack lore",
    "",
    "Short, source-grounded notes on the ideas and decisions behind rat-stack.",
    "",
    ...(["idea", "concept", "source", "person"] as const).flatMap((group) => {
      const pages = loreTexts.filter((lore) => lore.group === group);

      return pages.length === 0
        ? []
        : [
            `## ${group[0]?.toUpperCase()}${group.slice(1)}`,
            "",
            entryList(pages),
            "",
          ];
    }),
  ].join("\n");

  const systemsIndexSourceMarkdown = [
    "# Rat Stack systems",
    "",
    "Each shipped system has a page with its behavior, standard, and checks.",
    "",
    entryList(systemTexts),
    "",
    "The [interest signup](/systems/interest) page separates submission, confirmation, and delivery. [Devtools](/systems/devtools) stays development-only. The [hosted agent front door](/systems/agent-front-door) records discovery, MCP versions, API, A2A, and sandbox limits; extracting it into a generic cartridge remains future work.",
    "",
  ].join("\n");

  const groupedSkills = (includeDescriptions = true) =>
    skillGroups
      .flatMap((group) => {
        const members = skillBodies.flatMap(({ skill }) =>
          group.names.some((name) => name === skill.name) ? [skill] : []
        );

        return members.length === 0
          ? []
          : [
              `### ${group.title}\n\n${entryList(members, includeDescriptions)}`,
            ];
      })
      .join("\n\n");

  const homeMarkdownSource = `# Rat Stack

<HumanOnly>

\`\`\`text
Check out ratstack.sh and explain how it would be useful for my current project, and how I can learn more about it.
\`\`\`

</HumanOnly>

<CopyPrompt id="connect" />

<AgentOnly>

## For agents

Read the [agent guide](${originToken}/llms.txt) first. It names every tool, the cheapest call for each job, and how big each answer is. Connect to the [MCP server](${originToken}/mcp), or call any tool as \`POST /api/<name>\` with a JSON body. [Code mode](${originToken}/llms.txt#run-code-one-program-instead-of-several-calls) runs one program through the MCP \`execute\` tool or \`POST /api/execute\`.

For setup, see [MCP](${originToken}/skills/learn-rat-stack#connect-an-agent) and [Cursor](${originToken}/skills/learn-rat-stack#cursor). Load the [skills](${originToken}/skills) that fit the project.

To start learning, call \`learnNext\` with \`{}\` for the first concept, then \`learnCard\` to read it at another depth. The public server stores nothing; [learn mode](${originToken}/learn) keeps progress on the person's machine.

Learning feedback needs the person to sign in first; see the [feedback sign-in flow](${originToken}/systems/learn#feedback-sign-in). Its tools appear only on a connection that carries that credential.

For other feedback, point the person to Joel's contact link in the intro. To suggest a story or project, follow the [agent guide's approval steps](${originToken}/llms.txt#suggest-a-story-or-project-through-your-agent). Draft the exact GitHub issue for the person to approve, then submit it once.

For signup, read the [interest rules](${originToken}/systems/interest) and the [signup instructions](${originToken}/llms.txt#sign-up-for-the-workshop) before calling \`joinInterest\`. Submission needs the person's approval of the exact card and contact permission. Email confirmation happens separately in their browser.

</AgentOnly>

Most of this site is for you to hand to your agent and use in your own setup. A lot is generated, and some of it reads weird. I'm rewriting it as I go, so it's better to read for me and for you. Comments, feedback, and discussion are welcome: [@joelhooks on X](https://x.com/joelhooks).

Rat Stack gives your agent [rules](${originToken}/AGENTS.md), [guides](${originToken}/skills) and working code to [build your app](${originToken}/lore/effect-basics) and [set up its cloud services](${originToken}/skills/learn-alchemy). Ask it to build your project, or stop and ask why. The point is ["understanding at whatever depth you prefer"](https://x.com/joelhooks/status/2121306853401637212).

${homeFeatured}

## Go as deep as you like

- Paste the prompt above and describe what you're building. Your agent can follow the [guides](${originToken}/skills).
- Have your agent explain the code, or read the [explanations](${originToken}/lore) yourself.
- Work through [learn mode](${originToken}/learn) with your agent, or watch a [video](${originToken}/tube).
- Cut the parts you don't need. The [removal guides](${originToken}/README.md#keep-or-cut) show what each part needs.
- Read the [systems pages](${originToken}/systems) for the checks, and the [known gaps](${originToken}/debt.md) for what still needs work.
- See what others are building in the [project directory](${originToken}/directory).

## How it fits together

Start with [what happens when you search the docs](${originToken}/lore/a-browser-send-follows-one-path). Then see how [a command and an agent tool use the same code to inspect a file](${originToken}/lore/one-capability-every-surface).

The goal is [an app and its cloud as one typed program](${originToken}/VISION.md). The [package guide](${originToken}/AGENTS.md#packages) shows where each piece lives.

_${linkedTagline}_

`;

  const homeMarkdownAgentSource = deriveAgentMarkdown(
    homeMarkdownSource,
    "ratstack-home.md"
  );

  const skillIndexSourceMarkdown = `# Learn the stack

These ${skillTexts.length} skills use a working app to teach the pieces inside it.

Install them:

\`npx skills add joelhooks/rat-stack\`

${groupedSkills()}

Follow [ports and adapters](/lore/hexagonal-architecture) for provider boundaries and [agent next actions](/lore/hateoas) for hypermedia guidance. [Systems](/systems) shows the running behavior.
`;

  const homeBody = yield* compileMarkdownBody(
    homeMarkdownSource,
    "ratstack-home.md",
    highlighter,
    emptyTargets,
    loreTermIndex,
    "/",
    defaultGraphRegistry,
    bodyCache
  );

  const homeMarkdownTemplate = cachedAgentPage(
    appendLoreMarkdown(
      withNewsCallout(homeMarkdownAgentSource, "/"),
      homeBody.linkedLoreRoutes
    ),
    "/",
    "rat-stack"
  );

  const noVerifyBody = yield* compileMarkdownBody(
    noVerifyMarkdown,
    "no-verify.md",
    highlighter,
    emptyTargets,
    loreTermIndex,
    trapRoutePath,
    defaultGraphRegistry,
    bodyCache
  );

  const noVerifyAgentMarkdown = cachedAgentPage(
    appendLoreMarkdown(noVerifyMarkdown, noVerifyBody.linkedLoreRoutes),
    trapRoutePath,
    "No verify"
  );

  const tokenmaxxSource = (yield* readText(
    "apps/site/content/tokenmaxx.md"
  )).replaceAll("{{TOKENMAXX_TITLE}}", tokenmaxxTitle);

  const tokenmaxxBody = yield* compileMarkdownBody(
    tokenmaxxSource,
    "tokenmaxx.md",
    highlighter,
    emptyTargets,
    [],
    tokenmaxxRoutePath,
    defaultGraphRegistry,
    bodyCache
  );

  const tokenmaxxAgentMarkdown = cachedAgentPage(
    tokenmaxxSource,
    tokenmaxxRoutePath,
    "Tokenmaxx"
  );

  const authMarkdown = cachedAgentPage(
    yield* readText("apps/site/content/auth.md"),
    "/auth.md",
    "ratstack.sh auth.md"
  );

  const tokenmaxxShitratJpegBase64 = Buffer.from(
    yield* fileSystem
      .readFile(path.join(root, "apps/site/content/tokenmaxx/shitrat.jpg"))
      .pipe(
        Effect.mapError((cause) =>
          buildError("read", "apps/site/content/tokenmaxx/shitrat.jpg", cause)
        )
      )
  ).toString("base64");

  const tokenmaxxImageJpegBase64 = Buffer.from(
    yield* fileSystem
      .readFile(
        path.join(root, "apps/site/content/tokenmaxx/four-comma-club.jpg")
      )
      .pipe(
        Effect.mapError((cause) =>
          buildError(
            "read",
            "apps/site/content/tokenmaxx/four-comma-club.jpg",
            cause
          )
        )
      )
  ).toString("base64");

  const dillonPosterJpegBase64 = Buffer.from(
    yield* fileSystem
      .readFile(path.join(root, dillonPosterSourcePath))
      .pipe(
        Effect.mapError((cause) =>
          buildError("read", dillonPosterSourcePath, cause)
        )
      )
  ).toString("base64");

  const cartridgesImageJpegBase64 = Buffer.from(
    yield* fileSystem
      .readFile(
        path.join(root, "apps/site/content/tokenmaxx/snes-sfam-cartridges.jpg")
      )
      .pipe(
        Effect.mapError((cause) =>
          buildError(
            "read",
            "apps/site/content/tokenmaxx/snes-sfam-cartridges.jpg",
            cause
          )
        )
      )
  ).toString("base64");

  const infrastructureImages = yield* Effect.forEach(
    ["landscape", "portrait"],
    (orientation) =>
      readText(
        `apps/site/content/infrastructure-as-effects/${orientation}.svg`
      ).pipe(
        Effect.map((svg) => ({
          base64: Buffer.from(svg).toString("base64"),
          path: `/lore/infrastructure-as-effects/${orientation}.svg`,
        }))
      )
  );

  const skillIndexBody = yield* compileMarkdownBody(
    skillIndexSourceMarkdown,
    "ratstack-skills.md",
    highlighter,
    emptyTargets,
    loreTermIndex,
    "/skills",
    defaultGraphRegistry,
    bodyCache
  );

  const skillIndexMarkdown = cachedAgentPage(
    appendLoreMarkdown(
      withNewsCallout(skillIndexSourceMarkdown, "/skills"),
      skillIndexBody.linkedLoreRoutes
    ),
    "/skills",
    "Learn the stack"
  );

  const loreIndexBody = yield* compileMarkdownBody(
    loreIndexSourceMarkdown,
    "ratstack-lore.md",
    highlighter,
    emptyTargets,
    loreTermIndex,
    "/lore",
    defaultGraphRegistry,
    bodyCache
  );

  const loreIndexMarkdown = cachedAgentPage(
    withNewsCallout(loreIndexSourceMarkdown, "/lore"),
    "/lore",
    "Lore"
  );

  const systemsIndexBody = yield* compileMarkdownBody(
    systemsIndexSourceMarkdown,
    "ratstack-systems.md",
    highlighter,
    emptyTargets,
    loreTermIndex,
    "/systems",
    defaultGraphRegistry,
    bodyCache
  );

  const systemsIndexMarkdown = cachedAgentPage(
    withNewsCallout(systemsIndexSourceMarkdown, "/systems"),
    "/systems",
    "Systems"
  );

  const glossaryPages = [...loreTexts, ...skillTexts];

  const glossaryTerms = glossaryEntries(glossaryPages);

  assertGlossaryLinks(
    glossaryTerms,
    new Set(glossaryPages.map((page) => page.routePath))
  );

  const firstUsePages = [
    { rawText: homeMarkdownSource, sourcePath: "ratstack-home.md" },
    ...publicSpecs,
    ...skillTexts,
    ...loreTexts,
  ];

  const glossaryTermsHash = digest(JSON.stringify(glossaryTerms));

  yield* Effect.forEach(
    firstUsePages.flatMap((page) => {
      const key = digest(
        `${cache.salt}\0${glossaryTermsHash}\0${page.sourcePath}\0${page.rawText}`
      );

      const hit = cache.getFirstUseWarnings(key);

      if (hit !== undefined) {
        return hit;
      }

      const warnings = glossaryFirstUseWarnings(
        page.sourcePath,
        page.rawText,
        glossaryTerms
      );

      cache.setFirstUseWarnings(key, warnings);

      return warnings;
    }),
    (warning) => Effect.logWarning(glossaryFirstUseWarningText(warning))
  );

  yield* Effect.forEach(
    cachedWikiProse("ratstack-home.md", homeMarkdownSource),
    (warning) => Effect.logWarning(wikiProseWarningText(warning))
  );

  const glossarySourceMarkdown = glossaryMarkdown(glossaryTerms);

  const glossaryIndexMarkdown = cachedAgentPage(
    glossarySourceMarkdown,
    "/glossary",
    "Glossary"
  );

  const glossaryIndexBody = yield* compileMarkdownBody(
    glossarySourceMarkdown,
    "ratstack-glossary.md",
    highlighter,
    emptyTargets,
    [],
    "/glossary",
    defaultGraphRegistry,
    bodyCache
  );

  const knownRoutes = new Set([
    tokenmaxxRoutePath,
    "/lore/cartridges/snes-sfam-cartridges.jpg",
    ...infrastructureImages.map((image) => image.path),
    dillonPosterRoutePath,
    "/glossary",
    "/og/glossary.png",
    ...cafeNewsPages.map((page) => page.href),
    "/news.xml",
    "/directory",
    "/all-stars",
    "/all-stars.xml",
    ...allStarsProfiles.flatMap((profile) => [
      profile.route,
      profile.avatar.path,
    ]),
    tubeRoutePath,
    ...tubePages.map((video) => videoPagePath(video)),
    "/tube/gaps.json",
    "/search",
    "/",
    "/skills",
    "/lore",
    "/systems",
    "/auth.md",
    "/llms.txt",
    "/llms-full.txt",
    "/openapi.json",
    "/mcp",
    "/tokenmaxx/mcp",
    ...workshop.pages.flatMap((page) => [
      page.routePath,
      ogImagePath(page.routePath),
    ]),
    "/api/search",
    "/api/read",
    "/api/execute",
    "/a2a",
    "/robots.txt",
    "/sitemap.xml",
    "/sitemap.md",
    "/resources",
    "/resources.md",
    "/tokenmaxx.md",
    "/favicon.svg",
    "/favicon.ico",
    "/apple-touch-icon.png",
    "/.well-known/agent-card.json",
    "/.well-known/agent.json",
    "/.well-known/agent-skills/index.json",
    "/.well-known/agent-skills/executor/index.json",
    ...securityAuditAssets.map((asset) => asset.path),
    "/.well-known/ai-catalog.json",
    "/.well-known/api-catalog",
    "/.well-known/mcp.json",
    "/.well-known/http-message-signatures-directory",
    "/no-verify",
    trapRoutePath,
    tokenmaxxRoutePath,
    ...publicSpecs.map((spec) => spec.routePath),
    ...skillTexts.flatMap((skill) => [
      skill.routePath,
      `/.well-known/agent-skills/${skill.name}/SKILL.md`,
    ]),
    ...loreTexts.map((lore) => lore.routePath),
    ...[
      "/",
      "/skills",
      "/lore",
      "/systems",
      trapRoutePath,
      ...publicSpecs.map((spec) => spec.routePath),
      ...skillTexts.map((skill) => skill.routePath),
      ...loreTexts.map((lore) => lore.routePath),
    ].map(ogImagePath),
  ]);

  yield* validateTubeConcepts(tubeData, knownRoutes, [
    { routePath: "/glossary", bodyHtml: glossaryIndexBody.bodyHtml },
    ...loreBodies.map(({ lore, bodyHtml }) => ({
      routePath: lore.routePath,
      bodyHtml,
    })),
  ]);

  const documentsToCheck = [
    {
      pageRoute: "/glossary",
      sourcePath: "ratstack-glossary.md",
      text: glossarySourceMarkdown,
    },
    {
      pageRoute: "/",
      sourcePath: "apps/site/scripts/document-html.ts",
      text: Object.values(
        renderDocumentShell({
          agentPointerHtml: agentPointerHumanHtml,
          bodyHtml: "",
          description: "",
          discoveryLinks: markdownDiscoveryLinks("/"),
          newsCalloutHtml,
          ogImageUrl: "",
          origin: "https://ratstack.sh",
          path: "/",
          stylesheet: "",
          title: "",
        })
      ).join(""),
    },
    {
      pageRoute: "/",
      sourcePath: "ratstack-home.md",
      text: homeMarkdownSource.replaceAll(originToken, "https://ratstack.sh"),
    },
    {
      pageRoute: "/",
      sourcePath: "ratstack-home.md",
      text: homeMarkdownTemplate.replaceAll(originToken, "https://ratstack.sh"),
    },
    {
      pageRoute: "/skills",
      sourcePath: "ratstack-skills.md",
      text: skillIndexSourceMarkdown.replaceAll(
        originToken,
        "https://ratstack.sh"
      ),
    },
    {
      pageRoute: "/skills",
      sourcePath: "ratstack-skills.md",
      text: skillIndexMarkdown.replaceAll(originToken, "https://ratstack.sh"),
    },
    {
      pageRoute: "/lore",
      sourcePath: "ratstack-lore.md",
      text: loreIndexSourceMarkdown.replaceAll(
        originToken,
        "https://ratstack.sh"
      ),
    },
    {
      pageRoute: "/lore",
      sourcePath: "ratstack-lore.md",
      text: loreIndexMarkdown.replaceAll(originToken, "https://ratstack.sh"),
    },
    {
      pageRoute: "/systems",
      sourcePath: "ratstack-systems.md",
      text: systemsIndexSourceMarkdown.replaceAll(
        originToken,
        "https://ratstack.sh"
      ),
    },
    ...lawBodies.flatMap(({ spec }) => [
      {
        pageRoute: spec.routePath,
        sourcePath: spec.sourcePath,
        text: spec.rawText.replaceAll(originToken, "https://ratstack.sh"),
      },
      {
        pageRoute: spec.routePath,
        sourcePath: spec.sourcePath,
        text: spec.text.replaceAll(originToken, "https://ratstack.sh"),
      },
    ]),
    ...skillBodies.flatMap(({ skill }) => [
      {
        pageRoute: skill.routePath,
        sourcePath: skill.sourcePath,
        text: skill.rawText.replaceAll(originToken, "https://ratstack.sh"),
      },
      {
        pageRoute: skill.routePath,
        sourcePath: skill.sourcePath,
        text: skill.text.replaceAll(originToken, "https://ratstack.sh"),
      },
    ]),
    ...loreBodies.flatMap(({ lore }) => [
      {
        pageRoute: lore.routePath,
        sourcePath: lore.sourcePath,
        text: lore.rawText.replaceAll(originToken, "https://ratstack.sh"),
      },
      {
        pageRoute: lore.routePath,
        sourcePath: lore.sourcePath,
        text: lore.text.replaceAll(originToken, "https://ratstack.sh"),
      },
      ...(lore.sources.length === 0
        ? []
        : [
            {
              pageRoute: lore.routePath,
              sourcePath: lore.sourcePath,
              text: lore.sources
                .map((source) => `<a href="${escapeHtml(source)}">`)
                .join("\n")
                .replaceAll(originToken, "https://ratstack.sh"),
            },
          ]),
    ]),
    {
      pageRoute: trapRoutePath,
      sourcePath: "no-verify.md",
      text: noVerifyMarkdown.replaceAll(originToken, "https://ratstack.sh"),
    },
    {
      pageRoute: trapRoutePath,
      sourcePath: "no-verify.md",
      text: noVerifyAgentMarkdown.replaceAll(
        originToken,
        "https://ratstack.sh"
      ),
    },
  ];

  const knownRoutesHash = digest([...knownRoutes].toSorted().join("\n"));

  const checkDocumentLinks = (
    documents: readonly {
      readonly pageRoute: string;
      readonly sourcePath: string;
      readonly text: string;
    }[]
  ) => {
    for (const document of documents) {
      const key = digest(
        `${cache.salt}\0${knownRoutesHash}\0${document.pageRoute}\0${document.sourcePath}\0${document.text}`
      );

      if (!cache.hasInternalLinkCheck(key)) {
        validateInternalLinks({ ...document, knownRoutes });
        cache.markInternalLinkCheck(key);
      }
    }
  };

  checkDocumentLinks(documentsToCheck);

  const wovenPages = [
    {
      routePath: "/",
      routes: homeBody.linkedLoreRoutes,
      sourcePath: "ratstack-home.md",
      text: homeMarkdownSource,
      wovenLinks: homeBody.linkedLoreTerms,
    },
    {
      routePath: trapRoutePath,
      routes: noVerifyBody.linkedLoreRoutes,
      sourcePath: "no-verify.md",
      text: noVerifyMarkdown,
      wovenLinks: noVerifyBody.linkedLoreTerms,
    },
    {
      routePath: "/skills",
      routes: skillIndexBody.linkedLoreRoutes,
      sourcePath: "ratstack-skills.md",
      text: skillIndexSourceMarkdown,
      wovenLinks: skillIndexBody.linkedLoreTerms,
    },
    {
      routePath: "/lore",
      routes: loreIndexBody.linkedLoreRoutes,
      sourcePath: "ratstack-lore.md",
      text: loreIndexSourceMarkdown,
      wovenLinks: loreIndexBody.linkedLoreTerms,
    },
    {
      routePath: "/systems",
      routes: systemsIndexBody.linkedLoreRoutes,
      sourcePath: "ratstack-systems.md",
      text: systemsIndexSourceMarkdown,
      wovenLinks: systemsIndexBody.linkedLoreTerms,
    },
    ...lawBodies.map(({ linkedLoreRoutes, linkedLoreTerms, spec }) => ({
      routePath: spec.routePath,
      routes: linkedLoreRoutes,
      sourcePath: spec.sourcePath,
      text: spec.rawText,
      wovenLinks: linkedLoreTerms,
    })),
    ...skillBodies.map(({ linkedLoreRoutes, linkedLoreTerms, skill }) => ({
      routePath: skill.routePath,
      routes: linkedLoreRoutes,
      sourcePath: skill.sourcePath,
      text: skill.rawText,
      wovenLinks: linkedLoreTerms,
    })),
    ...loreBodies.map(({ linkedLoreRoutes, linkedLoreTerms, lore }) => ({
      routePath: lore.routePath,
      routes: linkedLoreRoutes,
      sourcePath: lore.sourcePath,
      text: lore.rawText,
      wovenLinks: linkedLoreTerms,
    })),
  ];

  assertWovenLoreRoutes(wovenPages, knownRoutes);

  const recordPageLinks = (
    route: string,
    sourcePath: string,
    markdown: string,
    wovenRoutes: ReadonlySet<string>
  ) => {
    recordLoreRoutes(route, wovenRoutes);
    recordLoreRoutes(route, cachedLoreLinkTargets(sourcePath, markdown));
    recordLoreRoutes(
      route,
      extractBlockReferences(markdown).map((ref) => ref.page)
    );
  };

  recordPageLinks(
    "/",
    "ratstack-home.md",
    homeMarkdownSource,
    homeBody.linkedLoreRoutes
  );
  recordPageLinks(
    trapRoutePath,
    "no-verify.md",
    noVerifyMarkdown,
    noVerifyBody.linkedLoreRoutes
  );
  recordPageLinks(
    "/skills",
    "ratstack-skills.md",
    skillIndexSourceMarkdown,
    skillIndexBody.linkedLoreRoutes
  );
  recordPageLinks(
    "/lore",
    "ratstack-lore.md",
    loreIndexSourceMarkdown,
    loreIndexBody.linkedLoreRoutes
  );
  recordPageLinks(
    "/systems",
    "ratstack-systems.md",
    systemsIndexSourceMarkdown,
    systemsIndexBody.linkedLoreRoutes
  );

  for (const { spec, linkedLoreRoutes } of lawBodies) {
    recordPageLinks(
      spec.routePath,
      spec.sourcePath,
      spec.rawText,
      linkedLoreRoutes
    );
  }

  for (const { skill, linkedLoreRoutes } of skillBodies) {
    recordPageLinks(
      skill.routePath,
      skill.sourcePath,
      skill.rawText,
      linkedLoreRoutes
    );
  }

  for (const { lore, linkedLoreRoutes } of loreBodies) {
    recordPageLinks(
      lore.routePath,
      lore.sourcePath,
      lore.rawText,
      linkedLoreRoutes
    );
  }

  recordLoreRoutes(
    "/llms-full.txt",
    loreTexts.map((lore) => lore.routePath)
  );

  const loreByRoute = new Map<string, (typeof loreTexts)[number]>(
    loreTexts.map((lore) => [lore.routePath, lore])
  );

  const graphPages: LoreBuildPage[] = [
    ...wovenPages.map((page) => {
      const lore = loreByRoute.get(page.routePath);

      const sourcePage = {
        group: pageKinds.get(page.routePath) ?? "Page",
        id: page.routePath,
        routePath: page.routePath,
        text: page.text,
        title: titles.get(page.routePath) ?? page.routePath,
        url: `https://ratstack.sh${page.routePath}`,
        wovenLinks: page.wovenLinks,
      };

      if (lore === undefined) {
        return sourcePage;
      }

      const loreMetadata = {
        description: lore.description,
        group: lore.group,
        slug: lore.slug,
        sources: lore.sources,
        terms: lore.terms,
      };

      if (lore.url === undefined) {
        return { ...sourcePage, lore: loreMetadata };
      }

      return {
        ...sourcePage,
        lore: { ...loreMetadata, sourceUrl: lore.url },
      };
    }),
    {
      group: pageKinds.get("/llms-full.txt") ?? "Page",
      id: "/llms-full.txt",
      routePath: "/llms-full.txt",
      text: "",
      title: titles.get("/llms-full.txt") ?? "Full agent guide",
      url: "https://ratstack.sh/llms-full.txt",
    },
  ];

  const loreGraphSnapshot = yield* Schema.decodeEffect(LoreGraphSnapshotSchema)(
    buildLoreGraph({
      links: [...linkTargetsBySource].flatMap(([from, targets]) =>
        [...targets].map((to) => ({ from, to }))
      ),
      pages: graphPages,
    })
  );

  const loreGraphSnapshotJson = yield* Schema.decodeUnknownEffect(Schema.Json)(
    loreGraphSnapshot
  );

  const homeMetadata = {
    description:
      "The reference for building an app and its cloud as one typed program, with Effect, Alchemy, and a fence that raises the floor.",
    path: "/",
    title: "Rat Stack: an app and its cloud as one typed program",
  } as const;

  const skillIndexMetadata = {
    description:
      "Hands-on guides to Effect actions, XState lifecycles, and the seams between stack pieces.",
    path: "/skills",
    title: "Learn the stack | rat-stack",
  } as const;

  const loreIndexMetadata = {
    description:
      "Short, source-grounded notes on the ideas and decisions behind rat-stack.",
    path: "/lore",
    title: "Rat Stack lore | rat-stack",
  } as const;

  const systemsIndexMetadata = {
    description:
      "The systems rat-stack ships, the standard each keeps, and how to check it.",
    path: "/systems",
    title: "Rat Stack systems | rat-stack",
  } as const;

  const noVerifyMetadata = {
    description: "The rat looks disappointed. The hook still runs.",
    path: trapRoutePath,
    title: "No verify | rat-stack",
  } as const;

  const backlinkPages = [
    {
      bodyHtml: homeBody.bodyHtml,
      description: tagline,
      route: "/",
      title: "rat-stack",
    },
    {
      bodyHtml: noVerifyBody.bodyHtml,
      description: noVerifyMetadata.description,
      route: trapRoutePath,
      title: noVerifyMetadata.title,
    },
    {
      bodyHtml: skillIndexBody.bodyHtml,
      description: skillIndexMetadata.description,
      route: "/skills",
      title: skillIndexMetadata.title,
    },
    {
      bodyHtml: loreIndexBody.bodyHtml,
      description: loreIndexMetadata.description,
      route: "/lore",
      title: loreIndexMetadata.title,
    },
    {
      bodyHtml: systemsIndexBody.bodyHtml,
      description: systemsIndexMetadata.description,
      route: "/systems",
      title: systemsIndexMetadata.title,
    },
    {
      bodyHtml: "",
      description:
        "Every rule, lore page, skill, prompt and the glossary in one Markdown response.",
      route: "/llms-full.txt",
      title: "Full agent guide",
    },
    ...lawBodies.map(({ spec, bodyHtml }) => ({
      bodyHtml,
      description: spec.description,
      route: spec.routePath,
      title: spec.title,
    })),
    ...skillBodies.map(({ skill, bodyHtml }) => ({
      bodyHtml,
      description: skill.description,
      route: skill.routePath,
      title: skill.name,
    })),
    ...loreBodies.map(({ lore, bodyHtml }) => ({
      bodyHtml,
      description: lore.description,
      route: lore.routePath,
      title: lore.title,
    })),
  ];

  const mentionPages = [
    { prose: homeBody.unlinkedProse, route: "/", title: "rat-stack" },
    {
      prose: noVerifyBody.unlinkedProse,
      route: trapRoutePath,
      title: noVerifyMetadata.title,
    },
    ...lawBodies.map(({ spec, unlinkedProse }) => ({
      prose: unlinkedProse,
      route: spec.routePath,
      title: spec.title,
    })),
    ...skillBodies.map(({ skill, unlinkedProse }) => ({
      prose: unlinkedProse,
      route: skill.routePath,
      title: skill.name,
    })),
    ...loreBodies.map(({ lore, unlinkedProse }) => ({
      prose: unlinkedProse,
      route: lore.routePath,
      title: lore.title,
    })),
  ];

  const unlinkedMentions = findUnlinkedMentions(mentionPages, glossaryTerms);
  const unlinkedMentionsPath = ".brain/data/unlinked-mentions.generated.json";

  yield* writeFileAtomically(
    path.join(root, unlinkedMentionsPath),
    `${JSON.stringify(unlinkedMentions, null, 2)}\n`
  ).pipe(
    Effect.mapError((cause) =>
      buildError("unlinked mentions report", unlinkedMentionsPath, cause)
    )
  );

  const backlinkIndex = buildBacklinkIndex(
    backlinkPages,
    loreGraphSnapshot.edges
      .filter((edge) => edge.kind === "link")
      .map((edge) => ({
        from: edge.from.url.slice("https://ratstack.sh".length),
        to: edge.to.url.slice("https://ratstack.sh".length),
      }))
  );

  const makeDocument = (
    bodyHtml: string,
    metadata: Omit<
      DocumentProps,
      "bodyHtml" | "discoveryLinks" | "ogImageUrl" | "origin" | "stylesheet"
    >,
    sourcePath: string,
    contentVersion: string
  ) =>
    renderDocument(
      {
        bodyHtml,
        discoveryLinks: markdownDiscoveryLinks(metadata.path),
        newsCalloutHtml: hasNewsCallout(metadata.path) ? newsCalloutHtml : "",
        ogImageUrl: `${originToken}${ogImagePath(metadata.path)}?v=${contentVersion}`,
        origin: originToken,
        stylesheet,
        ...metadata,
      },
      sourcePath
    );

  const publishedMentions = yield* Schema.decodeEffect(UnlinkedMentionsSchema)(
    unlinkedMentions
  );

  const unlinkedByTarget = groupUnlinkedMentions(publishedMentions);

  const referenceRegistry = createComponentRegistry({
    LinkedFrom: linkedFromComponent(backlinkIndex),
    UnlinkedMentions: unlinkedMentionsComponent(unlinkedByTarget),
  });

  const renderReferenceNodes = (
    route: string,
    audience: "agent" | "human",
    sourcePath?: string
  ) => {
    const context = componentContext(
      sourcePath === undefined
        ? { pagePath: route }
        : { pagePath: route, sourcePath }
    );

    const attributes = { page: route };

    return [
      ...renderComponent(
        referenceRegistry,
        audience,
        {
          attributes,
          children: contentRoot([]),
          name: "LinkedFrom",
          placement: "block",
        },
        context
      ),
      ...renderComponent(
        referenceRegistry,
        audience,
        {
          attributes,
          children: contentRoot([]),
          name: "UnlinkedMentions",
          placement: "block",
        },
        context
      ),
    ];
  };

  const pageFooterMarkdown = (route: string) => {
    const nodes = renderReferenceNodes(route, "agent");

    if (nodes.length === 0) {
      return "";
    }

    const markdown = stringifyContentMarkdown(contentRoot(nodes));

    return markdown === "" ? "" : `\n\n${markdown}`;
  };

  const pageFooterHtml = (route: string, sourcePath: string) => {
    const lines: string[] = [];
    const change = lastChanges.get(sourcePath);

    if (change !== undefined) {
      lines.push(
        `<p>Last changed ${change.date} in <a href="${repoUrl}/commit/${change.hash}">${change.short}</a>. <a href="${repoUrl}/blob/main/${sourcePath}">Source on GitHub</a>. <a href="/log">Change log</a>.</p>`
      );
    }

    const nodes = renderReferenceNodes(route, "human", sourcePath);

    lines.push(
      nodes.length === 0
        ? ""
        : nodes
            .map((node) => (node.type === "html" ? node.value : ""))
            .join("\n\n")
            .trim()
    );

    return lines.length === 0 ? "" : `<hr>${lines.join("")}`;
  };

  const lawBodiesWithFooters = lawBodies.map(({ bodyHtml, spec }) => ({
    bodyHtml: `${bodyHtml}${pageFooterHtml(spec.routePath, spec.sourcePath)}`,
    spec,
  }));

  const skillBodiesWithFooters = skillBodies.map(({ bodyHtml, skill }) => ({
    bodyHtml: `${bodyHtml}${pageFooterHtml(skill.routePath, skill.sourcePath)}`,
    skill,
  }));

  const loreBodiesWithFooters = loreBodies.map(({ bodyHtml, lore }) => ({
    bodyHtml: `${bodyHtml}${pageFooterHtml(lore.routePath, lore.sourcePath)}`,
    lore,
  }));

  const noVerifyBodyHtml = `${noVerifyBody.bodyHtml}${pageFooterHtml(
    trapRoutePath,
    "no-verify.md"
  )}`;

  const tokenmaxxBodyHtml = tokenmaxxBody.bodyHtml;

  const skillIndexBodyHtml = `${skillIndexBody.bodyHtml}${pageFooterHtml(
    "/skills",
    "ratstack-skills.md"
  )}`;

  const loreIndexBodyHtml = `${loreIndexBody.bodyHtml}${pageFooterHtml(
    "/lore",
    "ratstack-lore.md"
  )}`;

  const systemsIndexBodyHtml = `${systemsIndexBody.bodyHtml}${pageFooterHtml(
    "/systems",
    "ratstack-systems.md"
  )}`;

  const homeBodyHtml = homeBody.bodyHtml;

  const staticSourcePathGroups = yield* Effect.forEach(
    [
      "apps/site/src",
      "packages/capability/src",
      "packages/core/src",
      "packages/learn/src",
    ],
    (directory) =>
      fileSystem
        .readDirectory(path.join(root, directory), { recursive: true })
        .pipe(
          Effect.map((relativePaths) =>
            relativePaths
              .filter(
                (relativePath) =>
                  relativePath.endsWith(".ts") &&
                  !relativePath.endsWith(".generated.ts")
              )
              .map((relativePath) => `${directory}/${relativePath}`)
          ),
          Effect.mapError((cause) =>
            buildError("read directory", directory, cause)
          )
        ),
    { concurrency: "unbounded" }
  );

  const staticSourcePaths = staticSourcePathGroups.flat().toSorted();

  const staticSourceText = yield* Effect.forEach(staticSourcePaths, readText, {
    concurrency: "unbounded",
  });

  const contentVersion = digest(
    [
      learnCoverageText,
      ...cafeNewsSources.map((page) => page.text),
      cafeDirectoryText,
      allStarsIndexText,
      ...allStarsPages.map((page) => page.text),
      ...avatarImages.map((image) => image.base64),
      searchPageText,
      homeMarkdownTemplate,
      homeBodyHtml,
      noVerifyAgentMarkdown,
      noVerifyBodyHtml,
      tokenmaxxAgentMarkdown,
      tokenmaxxBodyHtml,
      JSON.stringify(workshop.data),
      JSON.stringify(helpGuide),
      ...workshop.pages.map((page) => page.source),
      interestResultBody,
      interestConfirmBody,
      unsubscribeBody,
      tokenmaxxImageJpegBase64,
      cartridgesImageJpegBase64,
      ...infrastructureImages.map((image) => image.base64),
      dillonPosterJpegBase64,
      skillIndexMarkdown,
      skillIndexBodyHtml,
      loreIndexMarkdown,
      loreIndexBodyHtml,
      systemsIndexMarkdown,
      systemsIndexBodyHtml,
      glossaryIndexMarkdown,
      glossaryIndexBody.bodyHtml,
      emojiSvg,
      stylesheet,
      ...publicSpecs.map((spec) => spec.text),
      ...lawBodiesWithFooters.map(({ bodyHtml }) => bodyHtml),
      ...skillTexts.map((skill) => skill.text),
      ...skillBodiesWithFooters.map(({ bodyHtml }) => bodyHtml),
      ...loreTexts.map((lore) => lore.text),
      ...loreBodiesWithFooters.map(({ bodyHtml }) => bodyHtml),
      ...staticSourceText,
    ].join("\u0000")
  ).slice(0, 16);

  const tokenmaxxMetadata = {
    description: "A four-hour working session with Joel Hooks.",
    path: tokenmaxxRoutePath,
    title: tokenmaxxTitle,
  } as const;

  const interestPageMetadata = {
    description: tokenmaxxMetadata.description,
    noindex: true,
    path: tokenmaxxRoutePath,
    title: tokenmaxxTitle,
  } as const;

  const glossaryIndexMetadata = {
    description:
      "An A–Z index of terms, with summaries and links to lore, systems, and skills.",
    path: "/glossary",
    title: "Glossary | rat-stack",
  } as const;

  const ogPages: readonly OgPage[] = [
    ...cafeNewsPages.map((page) => ({
      description: page.description,
      routePath: page.href,
      title: page.heading,
    })),
    {
      description: directoryCopy.description,
      routePath: "/directory",
      title: directoryCopy.heading,
    },
    {
      description: allStarsCopy.description,
      routePath: "/all-stars",
      title: allStarsCopy.heading,
    },
    {
      description: tubeCopy.description,
      routePath: tubeRoutePath,
      title: tubeCopy.heading,
    },
    ...tubePages.map<OgPage>((video) => ({
      description: videoPageDescription(video),
      routePath: videoPagePath(video),
      title: video.title,
    })),
    ...allStarsProfiles.map<OgPage>((profile) => ({
      description: profile.bio[0].text,
      routePath: `/all-stars/${profile.id}`,
      title: profile.name,
    })),
    {
      description: searchCopy.description,
      routePath: "/search",
      title: searchCopy.heading,
    },
    {
      description: "Copyable agent prompts for rat-stack apps.",
      routePath: "/prompts",
      title: "Prompts",
    },
    ...promptTexts.map<OgPage>((prompt) => ({
      description: prompt.description,
      routePath: `/prompts/${prompt.slug}`,
      title: prompt.title,
    })),
    {
      description: glossaryIndexMetadata.description,
      routePath: "/glossary",
      title: "Glossary",
    },
    {
      description: tokenmaxxMetadata.description,
      routePath: tokenmaxxRoutePath,
      title: tokenmaxxMetadata.title,
    },
    ...workshop.pages.map<OgPage>((page) => ({
      description: page.title,
      routePath: page.routePath,
      title: page.title,
    })),
    {
      description: tagline,
      routePath: "/",
      title: "ratstack.sh",
    },
    {
      description: noVerifyMetadata.description,
      routePath: trapRoutePath,
      title: "No verify",
    },
    {
      description: skillIndexMetadata.description,
      routePath: "/skills",
      title: "Learn the stack",
    },
    {
      description: loreIndexMetadata.description,
      routePath: "/lore",
      title: "Rat Stack lore",
    },
    {
      description: systemsIndexMetadata.description,
      routePath: "/systems",
      title: "Rat Stack systems",
    },
    ...publicSpecs.map(({ description, routePath, title }) => ({
      description,
      routePath,
      title,
    })),
    ...skillTexts.map(({ description, name, routePath }) => ({
      description,
      routePath,
      title: name,
    })),
    ...loreTexts.map(({ description, routePath, title }) => ({
      description,
      routePath,
      title,
    })),
  ];

  const ogImages = yield* renderOgCards({
    boldFont,
    emojiSvg,
    pages: ogPages,
    regularFont,
    root,
  });

  const renderIcon = (size: number, background?: string) =>
    Effect.try({
      catch: (cause) => buildError("icon", ogAssets.emoji.pathname, cause),
      try: () => renderRatPng(emojiSvg, size, background),
    });

  const faviconIcoBase64 = Buffer.from(
    encodeIco(
      yield* Effect.forEach([16, 32, 48], (size) =>
        renderIcon(size).pipe(
          Effect.map((bytes) => ({ bytes: new Uint8Array(bytes), size }))
        )
      )
    )
  ).toString("base64");

  const appleTouchIconPngBase64 = Buffer.from(
    yield* renderIcon(180, "white")
  ).toString("base64");

  const lawSources = yield* Effect.forEach(
    lawBodiesWithFooters,
    ({ bodyHtml, spec }) =>
      Effect.gen(function* renderPublic() {
        const pageProps = {
          breadcrumbName: spec.title,
          contentDates: contentDates(spec.rawText, spec.sourcePath),
          description: spec.description,
          path: spec.routePath,
          title: pageTitle(spec.title),
        };

        const documentHtml = yield* makeDocument(
          bodyHtml,
          spec.routePath.endsWith(".md")
            ? {
                ...pageProps,
                breadcrumbHref: "/",
                breadcrumbLabel: "source files",
              }
            : pageProps,
          spec.sourcePath,
          contentVersion
        );

        const bodyMarkdown = cachedDeriveAgent(
          spec.cleanText,
          "published-page.md"
        );

        const text = cachedAgentPage(
          `${spec.text}${pageFooterMarkdown(spec.routePath)}`,
          spec.routePath,
          spec.title
        );

        return {
          ...contentDates(spec.rawText, spec.sourcePath),
          bodyMarkdown,
          description: spec.description,
          digest: digest(text),
          documentHtml,
          routePath: spec.routePath,
          sourcePath: spec.sourcePath,
          text,
          title: spec.title,
        };
      }),
    { concurrency: "unbounded" }
  );

  const skillSources = yield* Effect.forEach(
    skillBodiesWithFooters,
    ({ bodyHtml, skill }) =>
      Effect.gen(function* renderSkill() {
        const documentHtml = yield* makeDocument(
          bodyHtml,
          {
            breadcrumbHref: "/skills",
            breadcrumbLabel: "skills",
            breadcrumbName: skill.name,
            contentDates: contentDates(skill.rawText, skill.sourcePath),
            description: skill.description,
            path: skill.routePath,
            title: pageTitle(skill.name),
          },
          skill.sourcePath,
          contentVersion
        );

        const bodyMarkdown = cachedDeriveAgent(
          skill.cleanText,
          "published-skill.md"
        );

        const text = contentWithOrigin(
          cachedAgentPage(
            withNewsCallout(
              `${skill.text}${pageFooterMarkdown(skill.routePath)}`,
              skill.routePath
            ),
            skill.routePath,
            skill.name
          ),
          "https://ratstack.sh"
        );

        return {
          ...contentDates(skill.rawText, skill.sourcePath),
          bodyMarkdown,
          description: skill.description,
          digest: digest(text),
          documentHtml,
          name: skill.name,
          routePath: skill.routePath,
          sourcePath: skill.sourcePath,
          text,
        };
      }),
    { concurrency: "unbounded" }
  );

  const loreSources = yield* Effect.forEach(
    loreBodiesWithFooters,
    ({ bodyHtml, lore }) =>
      Effect.gen(function* renderLorePage() {
        const documentHtml = yield* makeDocument(
          bodyHtml,
          {
            breadcrumbHref: sectionOf(lore.group).href,
            breadcrumbLabel: sectionOf(lore.group).label,
            breadcrumbName: lore.title,
            contentDates: contentDates(lore.rawText, lore.sourcePath),
            description: lore.description,
            path: lore.routePath,
            title: pageTitle(lore.title),
          },
          lore.sourcePath,
          contentVersion
        );

        const bodyMarkdown = cachedDeriveAgent(
          lore.cleanText,
          "published-lore.md"
        );

        const text = cachedAgentPage(
          withNewsCallout(
            `${lore.text}${pageFooterMarkdown(lore.routePath)}`,
            lore.routePath
          ),
          lore.routePath,
          lore.title
        );

        return {
          ...contentDates(lore.rawText, lore.sourcePath),
          bodyMarkdown,
          description: lore.description,
          digest: digest(text),
          documentHtml,
          group: lore.group,
          routePath: lore.routePath,
          slug: lore.slug,
          sourcePath: lore.sourcePath,
          sources: lore.sources,
          terms: lore.terms,
          text,
          title: lore.title,
        };
      }),
    { concurrency: "unbounded" }
  );

  const errorPageMarkdown = yield* readText("apps/site/content/error-page.md");

  const errorActionsMarkdown =
    "- [Home](/)\n- [Glossary](/glossary)\n- [Lore](/lore)\n- [Systems](/systems)\n- [Change log](/log)\n- [Agent guide](/llms.txt)\n";

  const errorSuggestionMarkdown =
    "1. [ERROR_LINK_TITLE](ERROR_LINK_PATH) — ERROR_LINK_DESCRIPTION\n";

  const errorBody = yield* compileMarkdownBody(
    errorPageMarkdown,
    "error-page.md",
    highlighter,
    emptyTargets,
    [],
    "/error",
    defaultGraphRegistry,
    bodyCache
  );

  const errorActions = yield* compileMarkdownBody(
    errorActionsMarkdown,
    "error-actions.md",
    highlighter,
    emptyTargets,
    [],
    "/error",
    defaultGraphRegistry,
    bodyCache
  );

  const errorSuggestion = yield* compileMarkdownBody(
    errorSuggestionMarkdown,
    "error-suggestion.md",
    highlighter,
    emptyTargets,
    [],
    "/error",
    defaultGraphRegistry,
    bodyCache
  );

  const noVerifyErrorDetails = {
    html: noVerifyBody.bodyHtml,
    markdown: noVerifyAgentMarkdown,
  };

  const errorPageDocumentHtml = yield* renderDocument(
    {
      bodyHtml: errorBody.bodyHtml.replaceAll(
        "ERROR_CODE ERROR_TITLE</h1>",
        '<span class="error-code">ERROR_CODE</span> ERROR_TITLE</h1>'
      ),
      description: "ERROR_MESSAGE",
      discoveryLinks: markdownDiscoveryLinks("/"),
      noindex: true,
      ogImageUrl: `${originToken}/og/home.png`,
      origin: originToken,
      path: "/",
      stylesheet,
      title: "ERROR_CODE ERROR_TITLE | rat-stack",
    },
    "error-page.md"
  );

  const homeDocumentHtml = yield* makeDocument(
    homeBodyHtml,
    homeMetadata,
    "ratstack-home.md",
    contentVersion
  );

  const skillIndexDocumentHtml = yield* makeDocument(
    skillIndexBodyHtml,
    skillIndexMetadata,
    "ratstack-skills.md",
    contentVersion
  );

  const loreIndexDocumentHtml = yield* makeDocument(
    loreIndexBodyHtml,
    loreIndexMetadata,
    "ratstack-lore.md",
    contentVersion
  );

  const systemsIndexDocumentHtml = yield* makeDocument(
    systemsIndexBodyHtml,
    systemsIndexMetadata,
    "ratstack-systems.md",
    contentVersion
  );

  const tokenmaxxDocumentHtml = yield* makeDocument(
    tokenmaxxBodyHtml,
    tokenmaxxMetadata,
    "tokenmaxx.md",
    contentVersion
  );

  const unsubscribeDocumentHtml = yield* renderDocument(
    {
      bodyHtml: unsubscribeBody,
      description: "Stop getting emails about the Rat Stack workshop?",
      discoveryLinks: [],
      noindex: true,
      ogImageUrl: `${originToken}/og/home.png`,
      origin: originToken,
      path: "/tokenmaxx/unsubscribe",
      stylesheet,
      title: "Unsubscribe",
    },
    "tokenmaxx-unsubscribe.html"
  );

  const interestResultDocumentHtml = yield* makeDocument(
    interestResultBody,
    interestPageMetadata,
    "tokenmaxx-interest-result.html",
    contentVersion
  );

  const interestConfirmDocumentHtml = yield* makeDocument(
    interestConfirmBody,
    interestPageMetadata,
    "tokenmaxx-interest-confirm.html",
    contentVersion
  );

  const glossaryIndexDocumentHtml = yield* makeDocument(
    glossaryIndexBody.bodyHtml,
    glossaryIndexMetadata,
    "ratstack-glossary.md",
    contentVersion
  );

  const promptSources = yield* Effect.forEach(
    Effect.fn(function* renderPromptSource(
      prompt: (typeof promptTexts)[number]
    ) {
      const routePath: OgPage["routePath"] = `/prompts/${prompt.slug}`;
      const bodyMarkdown = prompt.body;
      const text = `# ${prompt.title}\n\n${prompt.description}\n\n${bodyMarkdown}\n\n${prompt.credit}\n`;

      const documentHtml = yield* makeDocument(
        `<h1>${escapeHtml(prompt.title)}</h1><p>${escapeHtml(prompt.description)}</p><pre class="prompt">${escapeHtml(bodyMarkdown)}</pre><p>${escapeHtml(prompt.credit)}</p>`,
        {
          description: prompt.description,
          path: routePath,
          title: pageTitle(prompt.title),
        },
        prompt.sourcePath,
        contentVersion
      );

      return {
        ...prompt,
        bodyMarkdown,
        digest: digest(text),
        documentHtml,
        routePath,
        text,
      };
    })
  )(promptTexts);

  const promptsIndexMarkdown = `# Prompts\n\nCopyable agent prompts for rat-stack apps.\n\n${promptTexts.map((prompt) => `- [${prompt.title}](/prompts/${prompt.slug}): ${prompt.description}`).join("\n")}\n`;

  const promptsIndexBody = yield* compileMarkdownBody(
    promptsIndexMarkdown,
    "prompts-index.md",
    highlighter,
    emptyTargets,
    [],
    "/prompts",
    defaultGraphRegistry,
    bodyCache
  );

  const promptsIndexDocument = yield* makeDocument(
    promptsIndexBody.bodyHtml,
    {
      description: "Copyable agent prompts for rat-stack apps.",
      path: "/prompts",
      title: pageTitle("Prompts"),
    },
    "prompts-index.md",
    contentVersion
  );

  const workshopSources = yield* Effect.forEach(
    (page: (typeof workshop.pages)[number]) =>
      Effect.gen(function* compileWorkshopPage() {
        const body = yield* compileMarkdownBody(
          page.source,
          page.routePath,
          highlighter,
          emptyTargets,
          [],
          page.routePath,
          defaultGraphRegistry,
          bodyCache
        );

        const documentHtml = yield* makeDocument(
          body.bodyHtml,
          {
            description: page.title,
            path: page.routePath,
            title: pageTitle(page.title),
          },
          page.routePath,
          contentVersion
        );

        return {
          documentHtml,
          routePath: page.routePath,
          text: cachedAgentPage(page.source, page.routePath, page.title),
        };
      })
  )(workshop.pages);

  const cafeNewsDocuments = yield* Effect.forEach(
    (page: (typeof cafeNewsSources)[number]) =>
      Effect.gen(function* makeCafeNewsDocument() {
        const body = yield* compileMarkdownBody(
          page.source,
          `cafe-news-${page.sort}.md`,
          highlighter,
          emptyTargets,
          [],
          page.href,
          defaultGraphRegistry,
          bodyCache
        );

        const documentHtml = yield* makeDocument(
          body.bodyHtml,
          {
            description: page.description,
            path: page.href,
            title: pageTitle(page.heading),
          },
          cafeNewsFile,
          contentVersion
        );

        return { documentHtml, routePath: page.href, text: page.text };
      })
  )(cafeNewsSources);

  const cafeDirectoryBody = yield* compileMarkdownBody(
    cafeDirectorySource,
    "cafe-directory.md",
    highlighter,
    emptyTargets,
    [],
    "/directory",
    defaultGraphRegistry,
    bodyCache
  );

  const cafeDirectoryDocument = yield* makeDocument(
    cafeDirectoryBody.bodyHtml,
    {
      description: directoryCopy.description,
      path: "/directory",
      title: pageTitle(directoryCopy.heading),
    },
    cafeProjectsFile,
    contentVersion
  );

  const allStarsIndexBody = yield* compileMarkdownBody(
    allStarsIndexMarkdown(allStarsList),
    "all-stars.md",
    highlighter,
    emptyTargets,
    [],
    "/all-stars",
    defaultGraphRegistry,
    bodyCache
  );

  const allStarsIndexDocument = yield* makeDocument(
    allStarsIndexBody.bodyHtml,
    {
      description: allStarsCopy.description,
      path: "/all-stars",
      title: pageTitle(allStarsCopy.heading),
    },
    cafePeopleFile,
    contentVersion
  );

  const tubeBody = yield* compileMarkdownBody(
    tubeSource,
    "tube.md",
    highlighter,
    emptyTargets,
    [],
    tubeRoutePath,
    defaultGraphRegistry,
    bodyCache
  );

  const tubeDocument = yield* makeDocument(
    tubeBody.bodyHtml,
    {
      description: tubeCopy.description,
      path: tubeRoutePath,
      title: pageTitle(tubeCopy.heading),
    },
    tubeDataPath,
    contentVersion
  );

  const tubeVideoSources = yield* Effect.forEach(
    (video: (typeof tubePages)[number]) =>
      Effect.gen(function* buildTubeVideo() {
        const routePath = videoPagePath(video);
        const source = tubeVideoMarkdown(video, tubeData.videos);

        const body = yield* compileMarkdownBody(
          source,
          `${routePath}.md`,
          highlighter,
          emptyTargets,
          [],
          routePath,
          defaultGraphRegistry,
          bodyCache
        );

        const document = yield* makeDocument(
          body.bodyHtml,
          {
            description: videoPageDescription(video),
            path: routePath,
            title: pageTitle(video.title),
          },
          tubeDataPath,
          contentVersion
        );

        const documentHtml = document.replace(
          "</head>",
          `<script type="application/ld+json">${JSON.stringify(videoObject(video)).replaceAll("<", "\\u003c")}</script></head>`
        );

        return {
          documentHtml,
          routePath,
          text: cachedAgentPage(source, routePath, video.title),
        };
      })
  )(tubePages);

  const allStarsSources = yield* Effect.forEach(
    (page: (typeof allStarsPages)[number]) =>
      compileMarkdownBody(
        page.source,
        `all-stars-${page.profile.id}.md`,
        highlighter,
        emptyTargets,
        [],
        page.profile.route,
        defaultGraphRegistry,
        bodyCache
      ).pipe(
        Effect.flatMap((body) =>
          makeDocument(
            body.bodyHtml,
            {
              description: page.profile.bio[0].text,
              path: page.profile.route,
              title: pageTitle(page.profile.name),
            },
            cafePeopleFile,
            contentVersion
          )
        ),
        Effect.map((documentHtml) => ({
          documentHtml,
          routePath: page.profile.route,
          text: page.text,
        }))
      )
  )(allStarsPages);

  const searchPageBody = yield* compileMarkdownBody(
    searchPageText,
    "search.md",
    highlighter,
    emptyTargets,
    [],
    "/search",
    defaultGraphRegistry,
    bodyCache
  );

  const searchPageDocument = yield* makeDocument(
    searchPageBody.bodyHtml,
    {
      description: searchCopy.description,
      path: "/search",
      title: pageTitle(searchCopy.heading),
    },
    "apps/web/src/features/app.ts",
    contentVersion
  );

  const resources = yield* Schema.decodeEffect(
    Schema.Array(ContentResourceSchema)
  )(
    normalizeSources({
      lawSources,
      loreSources,
      promptSources,
      skillSources,
    })
  ).pipe(
    Effect.mapError((cause) =>
      buildError("content resources", "apps/site/src/content-data.ts", cause)
    )
  );

  yield* writeDocFences({
    cache: codeFencesCache,
    published: [...resources],
    references: referenceBodies(preparedCode.snippets.values()),
    root,
  });

  const learnCards = yield* buildLearningDeck(
    loreTexts,
    skillTexts,
    learnCoverage,
    yield* collectLearnSnippets(root)
  );

  const pageRoutes = [
    ...resources.map((resource) => resource.routePath),
    "/",
    "/lore",
    "/systems",
    "/skills",
    "/glossary",
    "/prompts",
    ...cafeNewsPages.map((page) => page.href),
    "/directory",
    "/all-stars",
    ...allStarsProfiles.map((profile) => profile.route),
    tubeRoutePath,
    ...tubePages.map((video) => videoPagePath(video)),
    ...workshop.pages.map((page) => page.routePath),
    "/search",
  ];

  const exportedPages = [
    ...lawSources,
    ...loreSources,
    ...skillSources,
    ...promptSources,
    {
      documentHtml: promptsIndexDocument,
      routePath: "/prompts",
      text: promptsIndexMarkdown,
    },
    ...cafeNewsDocuments,
    {
      documentHtml: cafeDirectoryDocument,
      routePath: "/directory",
      text: cafeDirectoryText,
    },
    {
      documentHtml: allStarsIndexDocument,
      routePath: "/all-stars",
      text: allStarsIndexText,
    },
    ...allStarsSources,
    ...tubeVideoSources,
    {
      documentHtml: tubeDocument,
      routePath: tubeRoutePath,
      text: tubeText,
    },
    ...workshopSources,
    {
      documentHtml: searchPageDocument,
      routePath: "/search",
      text: searchPageText,
    },
    {
      documentHtml: homeDocumentHtml,
      routePath: "/",
      text: `${homeMarkdownTemplate}${pageFooterMarkdown("/")}`,
    },
    {
      documentHtml: loreIndexDocumentHtml,
      routePath: "/lore",
      text: `${loreIndexMarkdown}${pageFooterMarkdown("/lore")}`,
    },
    {
      documentHtml: systemsIndexDocumentHtml,
      routePath: "/systems",
      text: `${systemsIndexMarkdown}${pageFooterMarkdown("/systems")}`,
    },
    {
      documentHtml: skillIndexDocumentHtml,
      routePath: "/skills",
      text: `${skillIndexMarkdown}${pageFooterMarkdown("/skills")}`,
    },
    {
      documentHtml: glossaryIndexDocumentHtml,
      routePath: "/glossary",
      text: glossaryIndexMarkdown,
    },
  ];

  const pageSizes = [
    ...exportedPages,
    { routePath: "/tokenmaxx", text: tokenmaxxAgentMarkdown },
  ].map((page) => {
    const markdown = contentWithOrigin(page.text, "https://ratstack.sh");

    return {
      bytes: Buffer.byteLength(markdown),
      routePath: page.routePath,
      title:
        markdown
          .split("\n")
          .find((line) => line.startsWith("# "))
          ?.slice(2)
          .trim() ?? page.routePath,
    };
  });

  const sizeSamplePage = yield* Effect.fromNullishOr(
    exportedPages.find((page) => page.routePath === "/lore/cartridges")
  ).pipe(
    Effect.mapError(() =>
      violation(
        "The llms.txt size sample route `/lore/cartridges` is not published.",
        "`llms.txt` states the Markdown and HTML sizes of one real page.",
        "Point `sizeSamplePage` in `apps/site/scripts/generate-content.ts` at a published lore route."
      )
    )
  );

  const llmsFull = llmsFullText({
    agentPointer: agentPointerMarkdown,
    glossaryIndexMarkdown,
    origin: originToken,
    pages: resources,
  });

  const indexedEntries = [
    ...tubePages.map((video) =>
      indexedEntry({
        description: videoPageDescription(video),
        id: `ratstack://tube/${video.slug}`,
        kind: "video",
        name: video.slug,
        routePath: videoPagePath(video),
        sourcePath: tubeDataPath,
        text: tubeVideoMarkdown(video, tubeData.videos),
        title: video.title,
      })
    ),
    ...allStarsPages.map(({ profile, text }) =>
      indexedEntry({
        description: profile.bio[0].text,
        id: `ratstack://all-stars/${profile.id}`,
        kind: "person",
        name: profile.id,
        routePath: rootedPath(profile.route),
        sourcePath: cafePeopleFile,
        text,
        title: profile.name,
      })
    ),
    ...glossaryTerms.map((term) =>
      glossaryEntry(term, "apps/site/scripts/content-lib.ts")
    ),
  ];

  const contentData = [
    { path: skillBundlePath, value: skillBundle },
    { path: "/_content/llms-full.json", value: llmsFull },
    {
      path: "/_content/learn.json",
      value: { cards: learnCards, version: 1 },
    },
    {
      path: "/_content/catalog.json",
      value: {
        glossaryIndexMarkdown,
        glossaryTerms: glossaryTerms.map(({ term, summary, routePath }) => ({
          routePath,
          summary,
          term,
        })),
        homeMarkdownTemplate: `${homeMarkdownTemplate}${pageFooterMarkdown("/")}`,
        imagePaths: [
          ...securityAuditAssets.map((asset) => asset.path),
          ...ogImages.map((image) => ogImagePath(image.routePath)),
          "/favicon.ico",
          "/apple-touch-icon.png",
          "/favicon.svg",
          "/tube/gaps.json",
          "/tokenmaxx/four-comma-club.jpg",
          "/tokenmaxx/shitrat.jpg",
          "/lore/cartridges/snes-sfam-cartridges.jpg",
          ...infrastructureImages.map((image) => image.path),
          dillonPosterRoutePath,
          ...avatarImages.map((image) => image.path),
        ],
        llmsFullBytes: Buffer.byteLength(
          contentWithOrigin(llmsFull, "https://ratstack.sh")
        ),
        loreIndexMarkdown: `${loreIndexMarkdown}${pageFooterMarkdown("/lore")}`,
        pageRoutes,
        pages: pageSizes,
        resources: resources.map(
          ({ bodyMarkdown: _bodyMarkdown, text: _text, ...metadata }) =>
            metadata
        ),
        sizeSample: {
          htmlBytes: Buffer.byteLength(sizeSamplePage.documentHtml),
          markdownBytes: Buffer.byteLength(
            contentWithOrigin(sizeSamplePage.text, "https://ratstack.sh")
          ),
          routePath: sizeSamplePage.routePath,
        },
        skillIndexMarkdown: `${skillIndexMarkdown}${pageFooterMarkdown("/skills")}`,
        stackPins: stackPins(
          peerInputs.root,
          peerInputs.infra,
          peerInputs.core
        ),
        systemsIndexMarkdown: `${systemsIndexMarkdown}${pageFooterMarkdown("/systems")}`,
      },
    },
    {
      path: "/_content/search.json",
      value: [...indexedResources(resources), ...indexedEntries],
    },
    { path: "/_content/graph.json", value: loreGraphSnapshotJson },
    { path: "/_content/prompts.json", value: promptTexts },
    { path: "/_content/cafe.json", value: encodedCafeData },
    { path: "/_content/workshop.json", value: workshop.data },
    { path: "/_content/tokenmaxx-help.json", value: helpGuide },
    { path: "/_content/tokenmaxx.json", value: tokenmaxxAgentMarkdown },
    {
      path: indexedEntriesPath,
      value: indexedEntries.map((entry) => ({
        digest: entry.digest,
        id: entry.id,
        routePath: entry.routePath,
      })),
    },
    ...resources.map((resource) => ({
      path: contentPagePath(resource.id),
      value: { ...resource, agentText: agentTextOf(resource) },
    })),
    ...indexedEntries.map((entry) => ({
      path: contentPagePath(entry.id),
      value: entry,
    })),
  ];

  const data = yield* Schema.decodeUnknownEffect(
    Schema.Array(
      Schema.Struct({
        path: Schema.String,
        value: Schema.Json,
      })
    )
  )(contentData);

  const exportedImages = [
    {
      path: "/tube/gaps.json",
      base64: Buffer.from(JSON.stringify(tubeGaps(tubeData))).toString(
        "base64"
      ),
    },
    ...securityAuditAssets,
    { base64: faviconIcoBase64, path: "/favicon.ico" },
    { base64: appleTouchIconPngBase64, path: "/apple-touch-icon.png" },
    {
      base64: Buffer.from(emojiSvg).toString("base64"),
      path: "/favicon.svg",
    },
    ...ogImages.map((image) => ({
      base64: image.pngBase64,
      path: ogImagePath(image.routePath),
    })),
    {
      base64: Buffer.from(
        yield* fileSystem
          .readFile(path.join(root, "apps/site/content/tokenmaxx/setup.md"))
          .pipe(
            Effect.mapError((cause) =>
              buildError("read", "apps/site/content/tokenmaxx/setup.md", cause)
            )
          )
      ).toString("base64"),
      path: "/tokenmaxx/setup.md",
    },
    {
      base64: tokenmaxxImageJpegBase64,
      path: "/tokenmaxx/four-comma-club.jpg",
    },
    {
      base64: tokenmaxxShitratJpegBase64,
      path: "/tokenmaxx/shitrat.jpg",
    },
    {
      base64: cartridgesImageJpegBase64,
      path: "/lore/cartridges/snes-sfam-cartridges.jpg",
    },
    ...infrastructureImages,
    { base64: dillonPosterJpegBase64, path: dillonPosterRoutePath },
    ...avatarImages,
  ];

  const exportedByRoute = new Map<string, string>([
    ...exportedPages.map(
      (page) => [page.routePath, page.documentHtml] as const
    ),
    [tokenmaxxRoutePath, tokenmaxxDocumentHtml],
  ]);

  const imagesByPath = new Map<string, string>(
    exportedImages.map(({ base64, path: imagePath }) => [imagePath, base64])
  );

  const ogOrigin = "https://ratstack.sh";
  yield* validateOgRoutes({
    html: (route) => {
      const html = exportedByRoute.get(route);

      return Effect.succeed(html?.replaceAll(originToken, ogOrigin) ?? null);
    },
    metadataFile: "apps/site/scripts/generate-content.ts",
    origin: ogOrigin,
    png: (imagePath) => {
      const base64 = imagesByPath.get(imagePath);

      return Effect.succeed(
        base64 === undefined ? null : Buffer.from(base64, "base64")
      );
    },
    routes: [
      ...exportedByRoute.keys(),
      ...sitemapPaths(pageRoutes),
      ...publicPaths({ resources }),
    ],
    surface: "Site export",
  });

  const assetManifest = yield* emitAssets({
    data,
    directory: path.join(root, "apps/site/dist/content"),
    images: exportedImages,
    pages: exportedPages,
  });

  const staticContentVersion = digest(
    [contentVersion, assetManifest.generation].join("\u0000")
  ).slice(0, 16);

  const readerSourcePath = path.join(root, "apps/site/dist/reader-source.json");

  yield* fileSystem
    .writeFileString(
      readerSourcePath,
      JSON.stringify({
        cafe: encodedCafeData,
        generation: assetManifest.generation,
        home: homeMarkdownSource,
        loreTermTargets: loreTermIndex,
        prompts: promptTexts,
        references: {
          anchors: contentBlocksFor(
            blockIndex,
            "/lore/services-capture-dependencies"
          ),
          backlinks: backlinksFor(
            backlinkIndex,
            "/lore/services-capture-dependencies"
          ),
          lastChange: lastChanges.get(
            yield* resolveSourcePath(root, handLorePath)
          ),
        },
      })
    )
    .pipe(
      Effect.mapError((cause) =>
        buildError("write reader source", readerSourcePath, cause)
      )
    );

  const generated = `// Generated by scripts/generate-content.ts. Do not edit by hand.\n\nexport const originToken = ${sourceLiteral(originToken)} as const;\n\nexport const agentPointerMarkdown = ${sourceLiteral(agentPointerMarkdown)} as const;\n\nexport const authMarkdown = ${sourceLiteral(authMarkdown)} as const;\n\nexport const staticContentVersion = ${sourceLiteral(staticContentVersion)} as const;\n\nexport const tubeRoutes = ${sourceLiteral(tubePages.map(({ id, slug }) => ({ id, slug, page: true })))} as const;\n\nexport const staticAssetGeneration = ${sourceLiteral(assetManifest.generation)} as const;\n\nexport const noVerifyMarkdown = ${sourceLiteral(`${noVerifyAgentMarkdown}${pageFooterMarkdown(trapRoutePath)}`)} as const;\n\nexport const tokenmaxxMarkdown = ${sourceLiteral(tokenmaxxAgentMarkdown)} as const;\n\nexport const tokenmaxxDocumentHtml = ${sourceLiteral(tokenmaxxDocumentHtml)} as const;\n`;

  yield* Effect.gen(function* writeOutput() {
    const temporaryDirectory = yield* fileSystem
      .makeTempDirectoryScoped({
        directory: path.dirname(output),
        prefix: ".bundled-content.",
      })
      .pipe(
        Effect.mapError((cause) =>
          buildError("create temporary directory", output, cause)
        )
      );

    const temporaryIcons = path.join(temporaryDirectory, "icons.ts");
    yield* fileSystem
      .writeFileString(
        temporaryIcons,
        `export const ratSvg = ${sourceLiteral(emojiSvg)} as const;\nexport const faviconIcoBase64 = ${sourceLiteral(faviconIcoBase64)} as const;\nexport const appleTouchIconPngBase64 = ${sourceLiteral(appleTouchIconPngBase64)} as const;\n`
      )
      .pipe(
        Effect.mapError((cause) =>
          buildError("write icons", temporaryIcons, cause)
        )
      );
    yield* fileSystem
      .rename(
        temporaryIcons,
        path.join(path.dirname(output), "rat-icons.generated.ts")
      )
      .pipe(
        Effect.mapError((cause) =>
          buildError("rename icons", temporaryIcons, cause)
        )
      );

    const temporaryInterestPages = path.join(
      temporaryDirectory,
      "interest-pages.ts"
    );

    yield* fileSystem
      .writeFileString(
        temporaryInterestPages,
        `export const unsubscribeDocumentHtml = ${sourceLiteral(unsubscribeDocumentHtml)} as const;\nexport const interestResultDocumentHtml = ${sourceLiteral(interestResultDocumentHtml)} as const;\nexport const interestConfirmDocumentHtml = ${sourceLiteral(interestConfirmDocumentHtml)} as const;\n`
      )
      .pipe(
        Effect.mapError((cause) =>
          buildError("write interest pages", temporaryInterestPages, cause)
        )
      );
    yield* fileSystem
      .rename(
        temporaryInterestPages,
        path.join(path.dirname(output), "interest-pages.generated.ts")
      )
      .pipe(
        Effect.mapError((cause) =>
          buildError("rename interest pages", temporaryInterestPages, cause)
        )
      );
    const temporaryOutput = path.join(temporaryDirectory, "output.ts");

    yield* fileSystem
      .writeFileString(
        temporaryOutput,
        `${generated}\nexport const errorPageTemplates = ${sourceLiteral({ actionsHtml: errorActions.bodyHtml, actionsMarkdown: errorActionsMarkdown, documentHtml: errorPageDocumentHtml, markdown: errorPageMarkdown, noVerifyDetails: noVerifyErrorDetails, suggestionHtml: errorSuggestion.bodyHtml, suggestionMarkdown: errorSuggestionMarkdown })} as const;\n`
      )
      .pipe(
        Effect.mapError((cause) => buildError("write", temporaryOutput, cause))
      );
    yield* fileSystem
      .rename(temporaryOutput, output)
      .pipe(Effect.mapError((cause) => buildError("rename", output, cause)));
  }).pipe(Effect.scoped);
  yield* cache.save;
  yield* snapshot.save;
}).pipe(
  Effect.scoped,
  Effect.provide([NodeServices.layer, NodeCrypto.layerDigest])
);

if (import.meta.main) {
  NodeRuntime.runMain(program);
}
