import { Effect, Result, Schema } from "effect";
import type { Root, RootContent } from "mdast";

import {
  inspectBrainSource,
  isBrainSource,
  mdfxSourceError,
} from "./brain-source.ts";
import { buildLoreGraph } from "./build-graph.ts";
import type { LoreBuildPage } from "./build-graph.ts";
import { buildError, ContentBuildError } from "./content-error.ts";
import {
  glossaryPatterns,
  scanGlossaryFirstUse,
} from "./glossary-first-use.ts";
import { contentLinks, parseContentMarkdown } from "./svx-ast.ts";
import { collectAnchors } from "./wiki-anchors.ts";
import {
  budgetIssue,
  compilerLimits,
  depthBudgetIssue,
  expansionBudgetIssue,
  sourceBudgetIssue,
} from "./wiki-budgets.ts";
import type {
  QuotedSource,
  WikiCompilerLimits,
  WikiCompilerOverrides,
} from "./wiki-budgets.ts";
import { collectWikiDiagnostics } from "./wiki-diagnostics.ts";
import { checkWikiLink, resolveWikiLink } from "./wiki-links.ts";
import type { WikiLocation, WikiTarget } from "./wiki-links.ts";
import type { RefDependency } from "./wiki-references.ts";
import {
  readWikiRefs,
  referenceCycles,
  stripExplicitIds,
} from "./wiki-references.ts";

export {
  buildError,
  ContentBuildError,
  ContentRuleViolation,
  violation,
} from "./content-error.ts";

export type {
  GlossaryFirstUseWarning,
  GlossaryTerm,
} from "./glossary-first-use.ts";

export {
  glossaryFirstUseWarnings,
  glossaryFirstUseWarningText,
  firstUseLinker,
  glossarySlug,
  linkGlossaryMarkdown,
} from "./glossary-first-use.ts";

export { contentHeadings, frontmatterData } from "./authored-markdown.ts";

export {
  contentCodeSpans,
  contentLinkHrefs,
  contentLinks,
  contentRoot,
  countHtmlElements,
  frontmatterSchemaError,
  htmlPlainText,
  htmlTokens,
  normalizeHtmlAttributeNewlines,
  parseContentMarkdown,
  scanLeadingFrontmatterFence,
  stringifyContentMarkdown,
  stringifySourceMarkdown,
  stripContentComments,
  stripHtmlComments,
  visitContentNodes,
  withMarkdownParseCache,
} from "./svx-ast.ts";

export type { ContentLink, HtmlToken, SvxYaml } from "./svx-ast.ts";

export {
  backlinkContext,
  backlinkRoute,
  buildBacklinkIndex,
} from "./wiki-backlinks.ts";

export type { BacklinkPage, BacklinkReference } from "./wiki-backlinks.ts";

export {
  availableAnchor,
  headingSlug,
  normalizeBlockText,
  sourceBlockText,
} from "./wiki-anchors.ts";

export {
  checkWikiLink,
  resolveWikiLink,
  WikiDiagnosticSchema,
} from "./wiki-links.ts";

export type { WikiDiagnostic, WikiLocation, WikiTarget } from "./wiki-links.ts";

export {
  InvalidWikiCompilerLimit,
  wikiCompilerLimits,
} from "./wiki-budgets.ts";

export type { WikiCompilerOverrides } from "./wiki-budgets.ts";

export type { RefDependency, RefTarget, WikiRef } from "./wiki-references.ts";

export {
  decodeLegacyRef,
  readLegacyRefs,
  explicitAnchor,
  readWikiRefs,
  referenceCycles,
  refTarget,
  selectBlockNodes,
  stripExplicitIds,
} from "./wiki-references.ts";

export interface WikiSourcePage extends LoreBuildPage {
  readonly sourcePath: string;
}

export interface WikiRedirect {
  readonly destination: string;
  readonly sourcePath: string;
  readonly line: number;
}

export {
  brainSourceStem,
  isBrainSource,
  listBrainSources,
  mdfxPlainText,
  parseBrainSourceSync,
} from "./brain-source.ts";

type Diagnostics = ReturnType<typeof collectWikiDiagnostics>;

export interface WikiTransclusion {
  readonly from: string;
  readonly to: string;
  readonly target: string;
  readonly start: number;
  readonly end: number;
  readonly nodes: readonly RootContent[];
  readonly childStarts: readonly number[];
}

const canonicalRoute =
  /^\/(?:[a-z0-9][a-z0-9._~-]*(?:\/[a-z0-9][a-z0-9._~-]*)*)?$/u;

export const wikiMdfxMessage = (message: string, sourcePath: string) => {
  const [problem = message, advice] = message.split(" Fix: ", 2);
  const firstSentence = /^.*?[.!?](?=\s|$)/u.exec(problem)?.[0];

  return {
    what: firstSentence ?? problem,
    fix:
      advice === undefined || advice.trim() === ""
        ? `repair the source in \`${sourcePath}\` at this line.`
        : advice,
  };
};

const readWikiRoot = Effect.fn("readWikiRoot")(function* readWikiRoot(
  page: WikiSourcePage,
  diagnostics: Diagnostics
): Effect.fn.Return<Root | undefined> {
  if (!isBrainSource(page.sourcePath)) {
    const parsed = yield* Effect.result(
      Effect.try({
        try: () => parseContentMarkdown(page.text, page.sourcePath),
        catch: (cause) =>
          Schema.is(ContentBuildError)(cause)
            ? cause
            : buildError("wiki source", page.sourcePath, cause),
      })
    );

    if (Result.isSuccess(parsed)) {
      return parsed.success;
    }

    diagnostics.add({
      file: page.sourcePath,
      line: 1,
      severity: "error",
      cause: parsed.failure,
      what: parsed.failure.message,
      why: "The compiler needs valid Markdown.",
      fix: `repair the source in \`${page.sourcePath}\`.`,
    });

    return undefined;
  }

  const inspection = inspectBrainSource(page.text, page.sourcePath);
  const lines = page.text.split(/\r\n|[\n\r]/u);

  for (const issue of inspection.diagnostics) {
    if (issue.code === "DuplicateAnchor") {
      const marker = lines[issue.line - 1]?.slice(issue.column - 1);

      const anchor = /^\{#(?<id>[a-zA-Z][\w-]*)\}/u.exec(marker ?? "")?.groups
        ?.id;

      diagnostics.add({
        code: issue.code,
        file: issue.sourcePath,
        line: issue.line,
        severity: "error",
        what:
          anchor === undefined
            ? "Duplicate wiki anchor."
            : `Duplicate wiki anchor ${anchor}.`,
        why: "A link or Ref must name exactly one location on its page.",
        fix: "rename the anchor on this line to an unused ID.",
      });
    } else {
      const { what, fix } = wikiMdfxMessage(issue.message, issue.sourcePath);

      diagnostics.add({
        code: issue.code,
        file: issue.sourcePath,
        line: issue.line,
        severity: "error",
        cause: buildError(
          "wiki source",
          page.sourcePath,
          mdfxSourceError([issue])
        ),
        what,
        why: "The compiler needs valid MDFX source.",
        fix,
      });
    }
  }

  return (inspection.valid ? inspection.document : inspection.partial)?.root;
});

const readWikiPages = Effect.fn("readWikiPages")(function* readWikiPages(
  input: readonly WikiSourcePage[],
  diagnostics: Diagnostics,
  depth: number
) {
  const entries = [];

  for (const page of input) {
    const root = yield* readWikiRoot(page, diagnostics);

    if (root === undefined) {
      continue;
    }

    const authored = isBrainSource(page.sourcePath);
    const tooDeep = depthBudgetIssue(root, page.sourcePath, depth);

    if (tooDeep !== null) {
      diagnostics.add(tooDeep);
      continue;
    }

    const { references } = readWikiRefs(
      root,
      page.sourcePath,
      true,
      diagnostics.add
    );

    const anchors = yield* collectAnchors(
      root,
      page.sourcePath,
      diagnostics.add,
      authored
    );

    const definitions = root.children.filter(
      ({ type }) => type === "definition"
    );

    const definitionUnits = definitions.reduce(
      (size, node) =>
        size +
        (node.position?.end.offset ?? 0) -
        (node.position?.start.offset ?? 0),
      0
    );

    entries.push([
      page.routePath,
      { page, root, references, definitions, definitionUnits, ...anchors },
    ] as const);
  }

  return new Map(entries);
});

type WikiPages = Effect.Success<ReturnType<typeof readWikiPages>>;

const validateRoutes = (
  sources: readonly WikiSourcePage[],
  pages: WikiPages,
  redirects: ReadonlyMap<string, WikiRedirect>,
  origin: string,
  diagnostics: Diagnostics
) => {
  const routes = new Set<string>();

  for (const { routePath, sourcePath } of sources) {
    if (
      !canonicalRoute.test(routePath) ||
      routes.has(routePath) ||
      redirects.has(routePath)
    ) {
      diagnostics.add({
        file: sourcePath,
        line: 1,
        severity: "error",
        what: `Invalid or duplicate wiki route ${routePath}.`,
        why: "Each published page needs its own canonical path, distinct from redirects.",
        fix: "choose a unique absolute route such as `/wiki/new-page`.",
      });
    }

    routes.add(routePath);
  }

  for (const [from, { destination, sourcePath, line }] of redirects) {
    const target = resolveWikiLink(destination, from, origin);
    const page = target === undefined ? undefined : pages.get(target.route);

    if (
      !canonicalRoute.test(from) ||
      page === undefined ||
      (target !== undefined &&
        target.fragment !== "" &&
        !page.anchors.has(target.fragment))
    ) {
      diagnostics.add({
        file: sourcePath,
        line,
        severity: "error",
        what: `Invalid redirect ${from} → ${destination}.`,
        why: "A redirect must reach a published page and anchor without a redirect chain.",
        fix: "change the redirect destination to an existing, canonical wiki path.",
      });
    }
  }
};

const followRedirect = (
  direct: WikiTarget,
  redirects: ReadonlyMap<string, WikiRedirect>,
  origin: string
): WikiTarget => {
  const destination = redirects.get(direct.route)?.destination;

  const resolved =
    destination === undefined
      ? undefined
      : resolveWikiLink(destination, direct.route, origin);

  if (resolved === undefined) {
    return direct;
  }

  return {
    route: resolved.route,
    fragment: resolved.fragment || direct.fragment,
  };
};

type PageEntry = NonNullable<ReturnType<WikiPages["get"]>>;

const firstRefAt = (references: PageEntry["references"], offset: number) => {
  let low = 0;
  let high = references.length;

  while (low < high) {
    const middle = Math.floor((low + high) / 2);

    if ((references[middle]?.start ?? Infinity) < offset) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }

  return low;
};

interface WikiSelection {
  readonly nodes: readonly RootContent[];
  readonly firstChild: number;
  readonly lastChild: number;
  readonly units: number;
}

const wikiSelections = () => {
  const selections = new WeakMap<PageEntry, Map<string, WikiSelection>>();

  return (entry: PageEntry, id: string): WikiSelection | undefined => {
    const byId = selections.get(entry) ?? new Map<string, WikiSelection>();
    const saved = byId.get(id);

    if (saved !== undefined) {
      return saved;
    }

    const block = entry.blocks.get(id);

    if (id !== "" && block === undefined) {
      return undefined;
    }

    const selection =
      block === undefined
        ? {
            nodes: entry.root.children.filter(({ type }) => type !== "yaml"),
            firstChild: 0,
            lastChild: entry.references.length,
            units: entry.page.text.length,
          }
        : {
            nodes: [block.node, ...entry.definitions],
            firstChild: firstRefAt(entry.references, block.start),
            lastChild: firstRefAt(entry.references, block.end),
            units: block.end - block.start + entry.definitionUnits,
          };

    byId.set(id, selection);
    selections.set(entry, byId);

    return selection;
  };
};

const scanPageLinks = ({
  route,
  page,
  root,
  origin,
  knownRoutes,
  pages,
  redirects,
  diagnostics,
  edge,
}: {
  readonly route: string;
  readonly page: WikiSourcePage;
  readonly root: Root;
  readonly origin: string;
  readonly knownRoutes: ReadonlySet<string> | undefined;
  readonly pages: WikiPages;
  readonly redirects: ReadonlyMap<string, WikiRedirect>;
  readonly diagnostics: Diagnostics;
  readonly edge: (from: string, to: string, context: string) => void;
}) => {
  for (const { href, line, context } of contentLinks(
    root,
    true,
    true,
    page.sourcePath
  )) {
    const direct = resolveWikiLink(href, route, origin);

    if (direct === undefined) {
      continue;
    }

    const target = followRedirect(direct, redirects, origin);
    const targetPage = pages.get(target.route);

    const hasRoute =
      targetPage !== undefined || knownRoutes?.has(target.route) === true;

    const issue = checkWikiLink(
      href,
      target,
      { file: page.sourcePath, line },
      hasRoute,
      targetPage?.anchors
    );

    if (issue === undefined) {
      if (targetPage !== undefined) {
        edge(route, target.route, context);
      }
    } else {
      diagnostics.add(
        hasRoute
          ? issue
          : { ...issue, what: `Internal link ${href} ${issue.what}` }
      );
    }
  }
};

const scanPageGlossary = (
  page: WikiSourcePage,
  root: Root,
  patterns: ReturnType<typeof glossaryPatterns>,
  diagnostics: Diagnostics
) => {
  scanGlossaryFirstUse(page.sourcePath, root, patterns, (warning) => {
    diagnostics.add({
      severity: "warning",
      file: warning.file,
      line: warning.line,
      what: `Glossary first use of ${warning.term} needs a definition or link.`,
      why: "A reader meeting the term for the first time needs to know what it means.",
      fix: `link the first use as \`[${warning.term}](${warning.target})\` or define it in the same sentence.`,
    });
  });
};

const checkQuoteGraph = (
  dependencies: ReadonlyMap<string, readonly RefDependency[]>,
  quotes: ReadonlyMap<string, QuotedSource>,
  limit: number,
  diagnostics: Diagnostics
) => {
  const order: string[] = [];
  referenceCycles(dependencies, diagnostics.add, (key) => {
    order.push(key);
  });

  if (!diagnostics.hasErrors) {
    const issue = expansionBudgetIssue(order, dependencies, quotes, limit);

    if (issue !== null) {
      diagnostics.add(issue);
    }
  }
};

const directQuoteIssue = (
  ref: WikiLocation,
  edges: number,
  units: number,
  limits: WikiCompilerLimits
) => {
  if (edges > limits.dependencyEdges) {
    return budgetIssue(
      ref.file,
      ref.line,
      "Ref dependency edge count",
      edges,
      limits.dependencyEdges
    );
  }

  return units > limits.quotedUnits
    ? budgetIssue(
        ref.file,
        ref.line,
        "direct quote units",
        units,
        limits.quotedUnits
      )
    : null;
};

export const compileWiki = Effect.fn("compileWiki")(
  function* compileWiki(input: {
    readonly pages: readonly WikiSourcePage[];
    readonly origin: string;
    readonly redirects?: ReadonlyMap<string, WikiRedirect>;
    readonly glossaryPath?: string;
    readonly knownRoutes?: ReadonlySet<string>;
    readonly limits?: WikiCompilerOverrides;
  }) {
    const configured = compilerLimits(input.limits);

    if (Result.isFailure(configured)) {
      const cause = configured.failure;

      return {
        ok: false,
        diagnostics: [
          {
            file: "<wiki compiler limits>",
            line: 1,
            severity: "error",
            what: `Invalid wiki compiler limit ${cause.limit}: ${cause.value}.`,
            why: "An invalid override must not silently relax a resource budget.",
            fix: `Set \`limits.${cause.limit}\` to a nonnegative safe integer in the compiler input, or omit it.`,
            cause,
          },
        ],
      } as const;
    }

    const limits = configured.success;
    const diagnostics = collectWikiDiagnostics(limits.diagnostics);

    const overBudget = sourceBudgetIssue(input.pages, limits);

    if (overBudget !== null) {
      return { ok: false, diagnostics: [overBudget] } as const;
    }

    const pages = yield* readWikiPages(input.pages, diagnostics, limits.depth);
    const redirects = input.redirects ?? new Map<string, WikiRedirect>();

    validateRoutes(input.pages, pages, redirects, input.origin, diagnostics);

    const glossaryPath = input.glossaryPath ?? "/glossary";
    const glossary = pages.get(glossaryPath);
    const terms = glossary?.terms ?? [];

    if (glossary !== undefined && terms.length > limits.glossaryTerms) {
      diagnostics.add(
        budgetIssue(
          glossary.page.sourcePath,
          1,
          "glossary term count",
          terms.length,
          limits.glossaryTerms
        )
      );

      return { ok: false, diagnostics: diagnostics.result() } as const;
    }

    const patterns = glossaryPatterns(
      terms
        .filter(({ term }) => term !== "")
        .map(({ term, id }) => ({ term, routePath: `${glossaryPath}#${id}` }))
    );

    const select = wikiSelections();
    let dependencyEdges = 0;
    let quotedUnits = 0;

    const contexts = new Map<string, Map<string, string>>();
    const transclusions: WikiTransclusion[] = [];
    const quotes = new Map<string, QuotedSource>();

    const dependencies = new Map<
      string,
      { file: string; line: number; to: string }[]
    >();

    const edge = (from: string, to: string, context: string) => {
      if (from === to) {
        return;
      }

      const incoming = contexts.get(to) ?? new Map<string, string>();

      if ((incoming.get(from) ?? "") === "") {
        incoming.set(from, context);
      }

      contexts.set(to, incoming);
    };

    for (const [route, { page, root, references }] of pages) {
      scanPageLinks({
        route,
        page,
        root,
        origin: input.origin,
        knownRoutes: input.knownRoutes,
        pages,
        redirects,
        diagnostics,
        edge,
      });

      if (route !== glossaryPath) {
        scanPageGlossary(page, root, patterns, diagnostics);
      }

      for (const ref of references) {
        const { route: to, fragment: id } = followRedirect(
          { route: ref.target.page || route, fragment: ref.target.id },
          redirects,
          input.origin
        );

        const targetPage = pages.get(to);

        const selection =
          targetPage === undefined ? undefined : select(targetPage, id);

        if (targetPage === undefined || selection === undefined) {
          diagnostics.add({
            file: ref.file,
            line: ref.line,
            severity: "error",
            what: `Missing Ref target ${to}${id === "" ? "" : `#${id}`}.`,
            why: "A Ref quotes a page or explicitly named block that must exist.",
            fix: "restore the target or point the `<Ref>` to a published page or explicit block.",
          });
          continue;
        }

        const { nodes, firstChild, lastChild, units } = selection;
        dependencyEdges += lastChild - firstChild;
        quotedUnits += units;

        const excess = directQuoteIssue(
          ref,
          dependencyEdges,
          quotedUnits,
          limits
        );

        if (excess !== null) {
          diagnostics.add(excess);

          return { ok: false, diagnostics: diagnostics.result() } as const;
        }

        const key = `${route}:${ref.start}`;
        quotes.set(key, { file: ref.file, line: ref.line, units });

        const children = targetPage.references.slice(firstChild, lastChild);
        transclusions.push({
          from: route,
          to,
          target: id,
          start: ref.start,
          end: ref.end,
          nodes,
          childStarts: children.map(({ start }) => start),
        });
        dependencies.set(
          key,
          children.map(({ start }) => ({
            file: ref.file,
            line: ref.line,
            to: `${to}:${start}`,
          }))
        );
        edge(route, to, "");
      }
    }

    checkQuoteGraph(dependencies, quotes, limits.quotedUnits, diagnostics);

    if (diagnostics.hasErrors) {
      return { ok: false, diagnostics: diagnostics.result() } as const;
    }

    const links = [...contexts].flatMap(([to, incoming]) =>
      [...incoming.keys()].map((from) => ({ from, to }))
    );

    return {
      ok: true,
      diagnostics: diagnostics.result(),
      snapshot: buildLoreGraph({ pages: input.pages, links }),
      backlinks: contexts,
      headingIds: new Map(
        [...pages].map(([route, page]) => [route, page.headingIds])
      ),
      transclusions: transclusions.map((transclusion) => {
        const nodes = structuredClone(transclusion.nodes);
        stripExplicitIds(nodes);

        return { ...transclusion, nodes };
      }),
    } as const;
  }
);
