import {
  toCodeMode,
  toExecuteCapability,
} from "@rat-stack/capability/code-mode";
import type {
  CodeModeHost,
  CodeModeOptions,
} from "@rat-stack/capability/code-mode";
import { defineContract } from "@rat-stack/capability/contract";
import { implement } from "@rat-stack/capability/implement";
import { Effect, Match, Option, Schema } from "effect";

import {
  allEntries,
  buildConceptGraph,
  buildSearchIndex,
  buildTaxonomyTree,
  canonicalId,
  categoriesFor,
  claimsForConcept,
  healthStatusFor,
  resolvePageById,
  searchCorpusIndex,
} from "./corpus.js";
import {
  CorpusLoadError,
  EntrySchema,
  GraphEdgeSchema,
  GraphNodeSchema,
  HealthStatusSchema,
  RenderedClaimSchema,
  RenderedConceptLessonSchema,
  RenderedQuoteSchema,
  SearchClaimSchema,
  SearchHitSchema,
  TaxonomyNodeSchema,
  UnknownCorpusPage,
} from "./schema.js";
import { PrivateWiki } from "./service.js";

const PRIVATE_ONLY_SURFACES = ["cli", "code-mode", "session"] as const;

const corpusReadAuth = {
  action: "corpus:read",
  policyClass: "invoke",
  surfaces: PRIVATE_ONLY_SURFACES,
} as const;

const readOnlyAnnotations = {
  destructive: false,
  idempotent: true,
  openWorld: false,
  readOnly: true,
} as const;

const BoundedLimit = Schema.Int.check(
  Schema.isBetween({ maximum: 50, minimum: 1 })
);

const ListLimit = Schema.Int.check(
  Schema.isBetween({ maximum: 100, minimum: 1 })
);

const CorpusFailure = Schema.Union([CorpusLoadError, UnknownCorpusPage]);

export const wikiOverviewContract = defineContract("wikiOverview", {
  annotations: readOnlyAnnotations,
  authorization: corpusReadAuth,
  description:
    "Return corpus health counts, category summaries, and top SKOS concepts for the private wiki.",
  failure: CorpusLoadError,
  input: Schema.Struct({}),
  output: Schema.Struct({
    categories: Schema.Array(
      Schema.Struct({
        count: Schema.Natural,
        label: Schema.String,
        pageType: Schema.String,
      })
    ),
    health: HealthStatusSchema,
    title: Schema.String,
    topConcepts: Schema.Array(Schema.String),
  }),
});

export const wikiSearchContract = defineContract("wikiSearch", {
  annotations: readOnlyAnnotations,
  authorization: corpusReadAuth,
  description:
    "Search private wiki page titles, SKOS altLabels, and atomic claims with bounded pagination.",
  failure: CorpusLoadError,
  input: Schema.Struct({
    limit: Schema.optionalKey(BoundedLimit),
    offset: Schema.optionalKey(Schema.Natural),
    query: Schema.NonEmptyString,
  }),
  output: Schema.Struct({
    claims: Schema.Array(SearchClaimSchema),
    next: Schema.NullOr(Schema.Struct({ offset: Schema.Natural })),
    offset: Schema.Natural,
    pages: Schema.Array(SearchHitSchema),
    remainingClaims: Schema.Natural,
    remainingPages: Schema.Natural,
    totalClaims: Schema.Natural,
    totalPages: Schema.Natural,
  }),
});

export const wikiGetPageContract = defineContract("wikiGetPage", {
  annotations: readOnlyAnnotations,
  authorization: corpusReadAuth,
  description:
    "Read one private wiki page, lesson, chapter, or SKOS concept by id (resolving retired aliases) with bounded body length.",
  failure: CorpusFailure,
  input: Schema.Struct({
    id: Schema.NonEmptyString,
    maxBodyChars: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 40_000, minimum: 200 }))
    ),
  }),
  output: Schema.Struct({
    altLabels: Schema.Array(Schema.String),
    backlinks: Schema.Array(EntrySchema),
    body: Schema.String,
    bodyTruncated: Schema.Boolean,
    broader: Schema.Array(EntrySchema),
    canonicalId: Schema.String,
    claims: Schema.Array(RenderedClaimSchema),
    entry: EntrySchema,
    lessons: Schema.Array(RenderedConceptLessonSchema),
    narrower: Schema.Array(EntrySchema),
    quotes: Schema.Array(RenderedQuoteSchema),
    related: Schema.Array(EntrySchema),
    unlinked: Schema.Array(EntrySchema),
  }),
});

export const wikiListPagesContract = defineContract("wikiListPages", {
  annotations: readOnlyAnnotations,
  authorization: corpusReadAuth,
  description:
    "List pages in the private wiki, optionally filtered by page type, with bounded pagination.",
  failure: CorpusLoadError,
  input: Schema.Struct({
    limit: Schema.optionalKey(ListLimit),
    offset: Schema.optionalKey(Schema.Natural),
    type: Schema.optionalKey(Schema.NonEmptyString),
  }),
  output: Schema.Struct({
    entries: Schema.Array(EntrySchema),
    next: Schema.NullOr(Schema.Struct({ offset: Schema.Natural })),
    offset: Schema.Natural,
    remaining: Schema.Natural,
    total: Schema.Natural,
  }),
});

export const wikiTaxonomyContract = defineContract("wikiTaxonomy", {
  annotations: readOnlyAnnotations,
  authorization: corpusReadAuth,
  description:
    "Inspect the SKOS taxonomy tree from top concepts or a chosen root concept id with bounded depth and node count.",
  failure: CorpusFailure,
  input: Schema.Struct({
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 200, minimum: 1 }))
    ),
    maxDepth: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 8, minimum: 1 }))
    ),
    rootId: Schema.optionalKey(Schema.NonEmptyString),
  }),
  output: Schema.Struct({
    nodes: Schema.Array(TaxonomyNodeSchema),
    roots: Schema.Array(Schema.String),
    truncated: Schema.Boolean,
  }),
});

export const wikiConceptGraphContract = defineContract("wikiConceptGraph", {
  annotations: readOnlyAnnotations,
  authorization: corpusReadAuth,
  description:
    "Inspect broader and related SKOS graph edges for the corpus or the 1-hop neighborhood of one concept.",
  failure: CorpusFailure,
  input: Schema.Struct({
    conceptId: Schema.optionalKey(Schema.NonEmptyString),
    limit: Schema.optionalKey(ListLimit),
  }),
  output: Schema.Struct({
    edges: Schema.Array(GraphEdgeSchema),
    nodes: Schema.Array(GraphNodeSchema),
    truncated: Schema.Boolean,
    unlinkedCount: Schema.Natural,
  }),
});

export const wikiClaimsForConceptContract = defineContract(
  "wikiClaimsForConcept",
  {
    annotations: readOnlyAnnotations,
    authorization: corpusReadAuth,
    description:
      "Return bounded atomic claims linked to a SKOS concept with source lesson/chapter and timestamp/page citations.",
    failure: CorpusFailure,
    input: Schema.Struct({
      conceptId: Schema.NonEmptyString,
      limit: Schema.optionalKey(BoundedLimit),
      offset: Schema.optionalKey(Schema.Natural),
    }),
    output: Schema.Struct({
      claims: Schema.Array(RenderedClaimSchema),
      conceptId: Schema.String,
      next: Schema.NullOr(Schema.Struct({ offset: Schema.Natural })),
      offset: Schema.Natural,
      remaining: Schema.Natural,
      total: Schema.Natural,
    }),
  }
);

export const wikiOverview = implement(
  wikiOverviewContract,
  Effect.fn("PrivateWiki.wikiOverview")(function* wikiOverviewHandler() {
    const wiki = yield* PrivateWiki;
    const corpus = yield* wiki.snapshot;
    const categories = categoriesFor(corpus, wiki.config);
    const taxonomy = buildTaxonomyTree(corpus);

    return {
      categories: categories.map((category) => {
        let count = 0;

        for (const group of category.groups) {
          count += group.entries.length;
        }

        return {
          count,
          label: category.label,
          pageType: category.pageType,
        };
      }),
      health: healthStatusFor(corpus),
      title: wiki.config.title,
      topConcepts: taxonomy.topConcepts,
    };
  })
);

export const wikiSearch = implement(
  wikiSearchContract,
  Effect.fn("PrivateWiki.wikiSearch")(function* wikiSearchHandler({
    limit = 20,
    offset = 0,
    query,
  }) {
    const wiki = yield* PrivateWiki;
    const corpus = yield* wiki.snapshot;
    const index = buildSearchIndex(corpus, wiki.config);
    const results = searchCorpusIndex(index, query, { limit, offset });

    const remainingPages = Math.max(
      0,
      results.totalPages - offset - results.pages.length
    );

    const remainingClaims = Math.max(
      0,
      results.totalClaims - offset - results.claims.length
    );

    const hasMore = remainingPages > 0 || remainingClaims > 0;

    return {
      claims: results.claims,
      next: hasMore ? { offset: offset + limit } : null,
      offset,
      pages: results.pages,
      remainingClaims,
      remainingPages,
      totalClaims: results.totalClaims,
      totalPages: results.totalPages,
    };
  })
);

const truncateBody = (
  body: string,
  maxChars: number
): { readonly body: string; readonly truncated: boolean } =>
  body.length <= maxChars
    ? { body, truncated: false }
    : { body: body.slice(0, maxChars), truncated: true };

export const wikiGetPage = implement(
  wikiGetPageContract,
  Effect.fn("PrivateWiki.wikiGetPage")(function* wikiGetPageHandler({
    id,
    maxBodyChars = 16_000,
  }) {
    const wiki = yield* PrivateWiki;
    const corpus = yield* wiki.snapshot;
    const resolvedId = Option.getOrElse(canonicalId(corpus, id), () => id);

    const view = resolvePageById(
      corpus,
      wiki.config,
      resolvedId,
      `/wiki/${resolvedId}`
    );

    return yield* Match.value(view).pipe(
      Match.tag("Lesson", (lesson) => {
        const combined = [lesson.before, lesson.after]
          .filter((part) => part !== "")
          .join("\n\n");

        const cut = truncateBody(combined, maxBodyChars);

        return Effect.succeed({
          altLabels: [],
          backlinks: lesson.backlinks,
          body: cut.body,
          bodyTruncated: cut.truncated,
          broader: [],
          canonicalId: resolvedId,
          claims: lesson.claims,
          entry: lesson.entry,
          lessons: [],
          narrower: [],
          quotes: lesson.quotes,
          related: [],
          unlinked: [],
        });
      }),
      Match.tag("Concept", (concept) => {
        const cut = truncateBody(concept.body, maxBodyChars);

        return Effect.succeed({
          altLabels: concept.altLabels,
          backlinks: concept.backlinks,
          body: cut.body,
          bodyTruncated: cut.truncated,
          broader: concept.broader,
          canonicalId: resolvedId,
          claims: concept.claims,
          entry: concept.entry,
          lessons: concept.lessons,
          narrower: concept.narrower,
          quotes: [],
          related: concept.related,
          unlinked: concept.unlinked,
        });
      }),
      Match.tag("Article", (article) => {
        const cut = truncateBody(article.body, maxBodyChars);

        return Effect.succeed({
          altLabels: article.altLabels,
          backlinks: article.backlinks,
          body: cut.body,
          bodyTruncated: cut.truncated,
          broader: [],
          canonicalId: resolvedId,
          claims: [],
          entry: article.entry,
          lessons: [],
          narrower: [],
          quotes: [],
          related: article.concepts,
          unlinked: article.unlinked,
        });
      }),
      Match.orElse(() => Effect.fail(new UnknownCorpusPage({ id })))
    );
  })
);

export const wikiListPages = implement(
  wikiListPagesContract,
  Effect.fn("PrivateWiki.wikiListPages")(function* wikiListPagesHandler({
    limit = 50,
    offset = 0,
    type,
  }) {
    const wiki = yield* PrivateWiki;
    const corpus = yield* wiki.snapshot;
    const entries = allEntries(corpus, wiki.config);

    const filtered =
      type === undefined
        ? entries
        : entries.filter((entry) => entry.type === type);

    const page = filtered.slice(offset, offset + limit);
    const remaining = Math.max(0, filtered.length - offset - page.length);

    return {
      entries: page,
      next: remaining > 0 ? { offset: offset + page.length } : null,
      offset,
      remaining,
      total: filtered.length,
    };
  })
);

export const wikiTaxonomy = implement(
  wikiTaxonomyContract,
  Effect.fn("PrivateWiki.wikiTaxonomy")(function* wikiTaxonomyHandler({
    limit = 100,
    maxDepth = 4,
    rootId,
  }) {
    const wiki = yield* PrivateWiki;
    const corpus = yield* wiki.snapshot;
    const tree = buildTaxonomyTree(corpus);
    const nodeMap = new Map(tree.nodes.map((node) => [node.id, node] as const));

    const resolvedRoot =
      rootId === undefined
        ? undefined
        : Option.getOrElse(canonicalId(corpus, rootId), () => rootId);

    if (resolvedRoot !== undefined && !nodeMap.has(resolvedRoot)) {
      return yield* new UnknownCorpusPage({ id: resolvedRoot });
    }

    const roots =
      resolvedRoot === undefined ? tree.topConcepts : [resolvedRoot];

    const visited = new Set<string>();
    const collected: (typeof tree.nodes)[number][] = [];

    const queue: { readonly depth: number; readonly id: string }[] = roots.map(
      (id) => ({ depth: 0, id })
    );

    let truncated = false;

    while (queue.length > 0) {
      const current = queue.shift();

      if (current === undefined || visited.has(current.id)) {
        continue;
      }

      const node = nodeMap.get(current.id);

      if (node === undefined) {
        continue;
      }

      if (collected.length >= limit) {
        truncated = true;
        break;
      }

      visited.add(current.id);
      collected.push(node);

      if (current.depth < maxDepth) {
        for (const childId of node.narrower) {
          if (!visited.has(childId)) {
            queue.push({ depth: current.depth + 1, id: childId });
          }
        }
      } else if (node.narrower.length > 0) {
        truncated = true;
      }
    }

    return {
      nodes: collected,
      roots,
      truncated,
    };
  })
);

export const wikiConceptGraph = implement(
  wikiConceptGraphContract,
  Effect.fn("PrivateWiki.wikiConceptGraph")(function* wikiConceptGraphHandler({
    conceptId,
    limit = 60,
  }) {
    const wiki = yield* PrivateWiki;
    const corpus = yield* wiki.snapshot;
    const graph = buildConceptGraph(corpus);

    if (conceptId === undefined) {
      const nodes = graph.nodes.slice(0, limit);
      const allowed = new Set(nodes.map((node) => node.id));

      return {
        edges: graph.edges.filter(
          (edge) => allowed.has(edge.from) && allowed.has(edge.to)
        ),
        nodes,
        truncated: graph.nodes.length > limit,
        unlinkedCount: graph.unlinkedCount,
      };
    }

    const resolvedId = Option.getOrElse(
      canonicalId(corpus, conceptId),
      () => conceptId
    );

    if (!corpus.concepts.has(resolvedId)) {
      return yield* new UnknownCorpusPage({ id: conceptId });
    }

    const incident = graph.edges.filter(
      (edge) => edge.from === resolvedId || edge.to === resolvedId
    );

    const neighborIds = new Set<string>([resolvedId]);

    for (const edge of incident) {
      neighborIds.add(edge.from);
      neighborIds.add(edge.to);
    }

    const nodes = graph.nodes
      .filter((node) => neighborIds.has(node.id))
      .slice(0, limit);

    const allowed = new Set(nodes.map((node) => node.id));

    return {
      edges: incident.filter(
        (edge) => allowed.has(edge.from) && allowed.has(edge.to)
      ),
      nodes,
      truncated: neighborIds.size > limit,
      unlinkedCount: graph.unlinkedCount,
    };
  })
);

export const wikiClaimsForConcept = implement(
  wikiClaimsForConceptContract,
  Effect.fn("PrivateWiki.wikiClaimsForConcept")(
    function* wikiClaimsForConceptHandler({
      conceptId,
      limit = 25,
      offset = 0,
    }) {
      const wiki = yield* PrivateWiki;
      const corpus = yield* wiki.snapshot;

      const resolvedId = Option.getOrElse(
        canonicalId(corpus, conceptId),
        () => conceptId
      );

      if (!corpus.concepts.has(resolvedId)) {
        return yield* new UnknownCorpusPage({ id: conceptId });
      }

      const all = claimsForConcept(corpus, wiki.config, resolvedId);
      const claims = all.slice(offset, offset + limit);
      const remaining = Math.max(0, all.length - offset - claims.length);

      return {
        claims,
        conceptId: resolvedId,
        next: remaining > 0 ? { offset: offset + claims.length } : null,
        offset,
        remaining,
        total: all.length,
      };
    }
  )
);

export const privateWikiContracts = [
  wikiOverviewContract,
  wikiSearchContract,
  wikiGetPageContract,
  wikiListPagesContract,
  wikiTaxonomyContract,
  wikiConceptGraphContract,
  wikiClaimsForConceptContract,
] as const;

export const privateWikiCapabilities = [
  wikiOverview,
  wikiSearch,
  wikiGetPage,
  wikiListPages,
  wikiTaxonomy,
  wikiConceptGraph,
  wikiClaimsForConcept,
] as const;

const CODE_MODE_PATHS: ReadonlyMap<string, string> = new Map([
  ["wikiClaimsForConcept", "wiki.claimsForConcept"],
  ["wikiConceptGraph", "wiki.conceptGraph"],
  ["wikiGetPage", "wiki.getPage"],
  ["wikiListPages", "wiki.listPages"],
  ["wikiOverview", "wiki.overview"],
  ["wikiSearch", "wiki.search"],
  ["wikiTaxonomy", "wiki.taxonomy"],
]);

const codeModePathFor = (name: string): string =>
  CODE_MODE_PATHS.get(name) ?? name;

const FORBIDDEN_CALLERS: ReadonlySet<string> = new Set([
  "",
  "anonymous",
  "external",
  "guest",
  "public",
  "public-mcp",
]);

export interface PrivateWikiCodeModeOptions extends Omit<
  CodeModeOptions,
  "host" | "pathFor"
> {
  readonly authorize?: CodeModeHost["authorize"] | undefined;
  readonly caller: string;
  readonly deployment: "private-authorized" | "private-local";
}

const buildPrivateHost = (
  options: PrivateWikiCodeModeOptions
): CodeModeHost => {
  const normalizedCaller = options.caller.trim().toLowerCase();

  if (FORBIDDEN_CALLERS.has(normalizedCaller)) {
    throw new RangeError(
      "privateWikiCodeMode refuses blank, anonymous, or public callers. Paid or private corpora may only run for named local or authorized private agents."
    );
  }

  return {
    authorize: options.authorize ?? (() => Effect.succeed("allow")),
    caller: options.caller.trim(),
    visible: (contract) =>
      contract.annotations.readOnly && !contract.annotations.destructive,
  };
};

export const privateWikiCodeMode = (options: PrivateWikiCodeModeOptions) =>
  toCodeMode(privateWikiCapabilities, {
    ...options,
    host: buildPrivateHost(options),
    notes: [
      `Private corpus code-mode (${options.deployment}). Read-only bounded queries only; never expose this projection on public or external MCP surfaces.`,
      ...(options.notes ?? []),
    ],
    pathFor: codeModePathFor,
  });

export const privateWikiExecuteCapability = (
  options: PrivateWikiCodeModeOptions
) =>
  toExecuteCapability(privateWikiCapabilities, {
    ...options,
    host: buildPrivateHost(options),
    notes: [
      `Private corpus code-mode (${options.deployment}). Read-only bounded queries only; never expose this projection on public or external MCP surfaces.`,
      ...(options.notes ?? []),
    ],
    pathFor: codeModePathFor,
  });
