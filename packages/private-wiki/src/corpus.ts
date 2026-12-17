import {
  Array as Arr,
  Option,
  Order,
  Predicate,
  Schema,
  String as Str,
  pipe,
} from "effect";

import { formatVideoUrl, plainClaimText, wikiLinkPath } from "./references.js";
import {
  ArticleViewSchema,
  BrowseViewSchema,
  ClaimRowSchema,
  ConceptRowSchema,
  ConceptViewSchema,
  EdgeRowSchema,
  GraphViewSchema,
  HomeViewSchema,
  LessonRowSchema,
  LessonViewSchema,
  MissingViewSchema,
  PageRowSchema,
  QuoteRowSchema,
  SearchViewSchema,
  StoryRowSchema,
  TaxonomySchema,
  TaxonomyViewSchema,
} from "./schema.js";
import type {
  ArticleView,
  Category,
  ClaimRow,
  ConceptRow,
  CorpusConfig,
  CorpusSnapshot,
  CorpusSources,
  Entry,
  GraphEdge,
  GraphNode,
  GraphView,
  HealthStatus,
  HomeView,
  IdReference,
  LessonRow,
  LessonView,
  PageRow,
  PageView,
  RenderedClaim,
  RenderedConceptLesson,
  RenderedQuote,
  SearchClaim,
  SearchHit,
  SearchIndex,
  SearchView,
  TaxonomyNode,
  TaxonomyView,
  ConceptView,
} from "./schema.js";

export const defaultCorpusConfig: CorpusConfig = {
  brand: "Private Wiki",
  chapterGroupLabel: "Chapters",
  chapterSearchPrefixes: [],
  courseLabels: {},
  hiddenTypes: ["index", "glossary", "log"],
  pageCitationPrefix: "",
  subtitle: "Private structured corpus wiki",
  title: "Private Wiki",
  typeLabels: {
    chapter: "Chapters",
    concept: "Concepts",
    entity: "Entities",
    lesson: "Lessons",
    playbook: "Playbooks",
    question: "Questions",
    story: "Stories",
    synthesis: "Synthesis",
  },
  typeOrder: [
    "lesson",
    "chapter",
    "concept",
    "playbook",
    "story",
    "entity",
    "synthesis",
    "question",
  ],
  videoUrlBase: "https://vimeo.com/",
};

export const normalizeCorpusConfig = (
  overrides?: Partial<CorpusConfig>
): CorpusConfig => ({
  ...defaultCorpusConfig,
  ...overrides,
  courseLabels: {
    ...defaultCorpusConfig.courseLabels,
    ...overrides?.courseLabels,
  },
  typeLabels: {
    ...defaultCorpusConfig.typeLabels,
    ...overrides?.typeLabels,
  },
});

const firstNonEmpty = (...values: readonly (string | undefined)[]): string => {
  for (const value of values) {
    if (value !== undefined && value !== "") {
      return value;
    }
  }

  return "";
};

const decodePageRow = Schema.decodeUnknownOption(PageRowSchema);

const decodeLessonRow = Schema.decodeUnknownOption(LessonRowSchema);

const decodeConceptRow = Schema.decodeUnknownOption(ConceptRowSchema);

const decodeClaimRow = Schema.decodeUnknownOption(ClaimRowSchema);

const decodeStoryRow = Schema.decodeUnknownOption(StoryRowSchema);

const decodeEdgeRow = Schema.decodeUnknownOption(EdgeRowSchema);

const decodeQuoteRow = Schema.decodeUnknownOption(QuoteRowSchema);

const decodeTaxonomy = Schema.decodeUnknownOption(TaxonomySchema);

const decodeAliases = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.String)
);

const decodeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json)
);

const isJsonRecord = Schema.is(Schema.Record(Schema.String, Schema.Json));

const stripNullEntries = (value: Schema.Json): Schema.Json => {
  if (!Array.isArray(value) && isJsonRecord(value)) {
    const cleaned: Record<string, Schema.Json> = {};

    for (const key of Object.keys(value)) {
      const entry = value[key];

      if (entry !== null && entry !== undefined) {
        cleaned[key] = entry;
      }
    }

    return cleaned;
  }

  return value;
};

const decodeJsonl = <A>(
  decode: (value: Schema.Json) => Option.Option<A>,
  label: string,
  source: string,
  problems: string[]
): readonly A[] => {
  const results: A[] = [];
  const lines = source.split("\n");

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";

    if (line.trim() === "") {
      continue;
    }

    const parsed = decodeJson(line);

    if (Option.isNone(parsed)) {
      problems.push(`${label}:${String(index + 1)} is not valid JSON`);
      continue;
    }

    const row = decode(stripNullEntries(parsed.value));

    if (Option.isNone(row)) {
      problems.push(`${label}:${String(index + 1)} did not match the schema`);
      continue;
    }

    results.push(row.value);
  }

  return results;
};

const indexById = <A extends { readonly id: string }>(
  rows: readonly A[]
): ReadonlyMap<string, A> => new Map(rows.map((row) => [row.id, row] as const));

export const referenceId = (reference: IdReference): string =>
  Predicate.isString(reference) ? reference : reference.id;

export const loadCorpusFromSources = (
  sources: CorpusSources
): CorpusSnapshot => {
  const problems: string[] = [];

  const pages = decodeJsonl(
    decodePageRow,
    "pages",
    sources.pagesJsonl ?? "",
    problems
  );

  const lessons = decodeJsonl(
    decodeLessonRow,
    "lessons",
    sources.lessonsJsonl ?? "",
    problems
  );

  const concepts = decodeJsonl(
    decodeConceptRow,
    "concepts",
    sources.conceptsJsonl ?? "",
    problems
  );

  const claims = decodeJsonl(
    decodeClaimRow,
    "claims",
    sources.claimsJsonl ?? "",
    problems
  );

  const stories = decodeJsonl(
    decodeStoryRow,
    "stories",
    sources.storiesJsonl ?? "",
    problems
  );

  const edges = decodeJsonl(
    decodeEdgeRow,
    "edges",
    sources.edgesJsonl ?? "",
    problems
  );

  const quotes = decodeJsonl(
    decodeQuoteRow,
    "quotes",
    sources.quotesJsonl ?? "",
    problems
  );

  const taxonomySource = sources.taxonomyJson?.trim() ?? "";

  const taxonomy =
    taxonomySource === ""
      ? { concepts: {}, scheme: null, topConcepts: [] }
      : Option.getOrElse(
          Option.flatMap(decodeJson(taxonomySource), decodeTaxonomy),
          () => {
            problems.push("taxonomy/concepts.json did not match the schema");

            return { concepts: {}, scheme: null, topConcepts: [] };
          }
        );

  const aliasesSource = sources.aliasesJson?.trim() ?? "";

  const aliasRecord =
    aliasesSource === ""
      ? {}
      : Option.getOrElse(
          Option.flatMap(decodeJson(aliasesSource), decodeAliases),
          () => {
            problems.push("scripts/aliases.json did not match the schema");

            return {};
          }
        );

  return {
    aliases: new Map(Object.entries(aliasRecord)),
    bodies: sources.bodies ?? new Map(),
    claims: indexById(claims),
    concepts: indexById(concepts),
    edges,
    lessons: indexById(lessons),
    llmsFullTxt: sources.llmsFullTxt ?? "",
    llmsTxt: sources.llmsTxt ?? "",
    pages: indexById(pages),
    problems,
    quotes,
    stories: indexById(stories),
    taxonomy,
    version: sources.version ?? "memory",
  };
};

export const typeLabel = (pageType: string, config: CorpusConfig): string => {
  const configured = config.typeLabels[pageType];

  if (configured !== undefined) {
    return configured;
  }

  return `${pageType.charAt(0).toUpperCase()}${pageType.slice(1)}`;
};

const courseLabel = (course: string, config: CorpusConfig): string =>
  config.courseLabels[course] ?? course;

export const entryFor = (
  corpus: CorpusSnapshot,
  id: string
): Option.Option<Entry> => {
  const page = corpus.pages.get(id);

  if (page !== undefined) {
    return Option.some({
      id,
      summary: page.summary,
      title: page.title === "" ? id : page.title,
      type: page.type,
    });
  }

  const lesson = corpus.lessons.get(id);

  if (lesson !== undefined) {
    return Option.some({
      id,
      summary: lesson.summary,
      title: lesson.title === "" ? id : lesson.title,
      type: "lesson",
    });
  }

  const concept = corpus.concepts.get(id);

  if (concept !== undefined) {
    return Option.some({
      id,
      summary: concept.definition,
      title: concept.prefLabel === "" ? id : concept.prefLabel,
      type: "concept",
    });
  }

  return Option.none();
};

export const canonicalId = (
  corpus: CorpusSnapshot,
  id: string
): Option.Option<string> => {
  const canonical = corpus.aliases.get(id);

  if (
    canonical !== undefined &&
    canonical !== id &&
    Option.isSome(entryFor(corpus, canonical))
  ) {
    return Option.some(canonical);
  }

  return Option.none();
};

const entriesFor = (
  corpus: CorpusSnapshot,
  ids: readonly string[]
): readonly Entry[] => {
  const seen = new Set<string>();
  const resolved: Entry[] = [];

  for (const id of ids) {
    if (seen.has(id)) {
      continue;
    }

    seen.add(id);
    const maybe = entryFor(corpus, id);

    if (Option.isSome(maybe)) {
      resolved.push(maybe.value);
    }
  }

  return resolved;
};

const byTitle = Order.mapInput(Str.Order, (entry: Entry) =>
  entry.title.toLowerCase()
);

const lessonOrder = (corpus: CorpusSnapshot) =>
  Order.combine(
    Order.mapInput(
      Str.Order,
      (entry: Entry) => corpus.lessons.get(entry.id)?.course ?? ""
    ),
    Order.mapInput(
      Order.Number,
      (entry: Entry) => corpus.lessons.get(entry.id)?.order ?? 0
    )
  );

export const allEntries = (
  corpus: CorpusSnapshot,
  config: CorpusConfig
): readonly Entry[] => {
  const ids = [
    ...corpus.pages.keys(),
    ...corpus.lessons.keys(),
    ...corpus.concepts.keys(),
  ];

  return entriesFor(corpus, ids).filter(
    (entry) => !config.hiddenTypes.includes(entry.type)
  );
};

const chapterOrderOf = (corpus: CorpusSnapshot, id: string): number => {
  const raw = corpus.pages.get(id)?.frontmatter.order;

  return Predicate.isNumber(raw) ? raw : 0;
};

const groupsFor = (
  corpus: CorpusSnapshot,
  config: CorpusConfig,
  pageType: string,
  entries: readonly Entry[]
): Category["groups"] => {
  if (pageType === "chapter") {
    const sorted = Arr.sort(
      entries,
      Order.mapInput(Order.Number, (entry: Entry) =>
        chapterOrderOf(corpus, entry.id)
      )
    );

    return [{ entries: sorted, label: config.chapterGroupLabel }];
  }

  if (pageType !== "lesson") {
    return [
      {
        entries: Arr.sort(entries, byTitle),
        label: typeLabel(pageType, config),
      },
    ];
  }

  const sorted = Arr.sort(entries, lessonOrder(corpus));

  const grouped = Arr.groupBy(
    sorted,
    (entry) => corpus.lessons.get(entry.id)?.course ?? ""
  );

  return Object.entries(grouped).map(([course, courseEntries]) => ({
    entries: courseEntries,
    label: firstNonEmpty(courseLabel(course, config), "Lessons"),
  }));
};

export const categoriesFor = (
  corpus: CorpusSnapshot,
  config: CorpusConfig
): readonly Category[] => {
  const grouped = Arr.groupBy(
    allEntries(corpus, config),
    (entry) => entry.type
  );

  const types = Arr.sort(
    Object.keys(grouped),
    Order.mapInput(Order.Number, (pageType: string) => {
      const index = config.typeOrder.indexOf(pageType);

      return index === -1 ? config.typeOrder.length : index;
    })
  );

  return types.map((pageType) => ({
    groups: groupsFor(corpus, config, pageType, grouped[pageType] ?? []),
    label: typeLabel(pageType, config),
    pageType,
  }));
};

const renderClaim = (
  corpus: CorpusSnapshot,
  config: CorpusConfig,
  claim: ClaimRow
): RenderedClaim => {
  const lesson = corpus.lessons.get(claim.lessonId);
  const pageTitle = corpus.pages.get(claim.lessonId)?.title;

  const maybeVideo = formatVideoUrl(
    lesson === undefined ? "" : String(lesson.vimeoId),
    claim.seconds,
    config.videoUrlBase
  );

  return {
    id: claim.id,
    kind: claim.kind,
    lessonId: claim.lessonId,
    lessonTitle: firstNonEmpty(lesson?.title, pageTitle, claim.lessonId),
    plainText: plainClaimText(claim.text),
    text: claim.text,
    ts: claim.page > 0 ? `p. ${String(claim.page)}` : claim.ts,
    videoUrl: Option.getOrNull(maybeVideo),
  };
};

export const claimsForIds = (
  corpus: CorpusSnapshot,
  config: CorpusConfig,
  ids: readonly string[]
): readonly RenderedClaim[] => {
  const seen = new Set<string>();
  const resolved: RenderedClaim[] = [];

  for (const id of ids) {
    if (seen.has(id)) {
      continue;
    }

    seen.add(id);
    const claim = corpus.claims.get(id);

    if (claim !== undefined) {
      resolved.push(renderClaim(corpus, config, claim));
    }
  }

  return resolved;
};

const durationLabel = (seconds: number): string => {
  if (seconds <= 0) {
    return "";
  }

  const minutes = Math.floor(seconds / 60);
  const remainder = Math.floor(seconds % 60);

  return `${String(minutes)}:${String(remainder).padStart(2, "0")}`;
};

const stripLeadingHeading = (markdown: string): string =>
  markdown
    .replace(/^---[\s\S]*?---\n*/u, "")
    .replace(/^#\s+[^\n]*\n+/u, "")
    .trim();

const splitClaimsSection = (markdown: string): readonly [string, string] => {
  const marker = /^##\s+(?:Atomic\s+)?Claims\s*$/imu;
  const match = marker.exec(markdown);

  if (match === null) {
    return [markdown, ""];
  }

  const before = markdown.slice(0, match.index).trim();
  const rest = markdown.slice(match.index + match[0].length);
  const nextHeading = /\n##\s+/u.exec(rest);

  if (nextHeading === null) {
    return [before, ""];
  }

  const after = rest.slice(nextHeading.index + 1).trim();

  return [before, after];
};

const GRAPH_WIDTH = 1200;

const GRAPH_PADDING = 24;

const GRAPH_MIN_SIZE = 60;

const LAYOUT_ITERATIONS = 240;

const AREA_PER_NODE = 5200;

const GRAVITY = 0.02;

interface PlacedComponent {
  readonly nodes: readonly GraphNode[];
  readonly size: number;
}

const graphEdgesFor = (
  concepts: readonly ConceptRow[],
  ids: ReadonlySet<string>
): readonly GraphEdge[] => {
  const edges: GraphEdge[] = [];

  for (const concept of concepts) {
    for (const target of concept.broader) {
      if (ids.has(concept.id) && ids.has(target) && concept.id !== target) {
        edges.push({ from: concept.id, relation: "Broader", to: target });
      }
    }

    for (const target of concept.related) {
      if (
        concept.id < target &&
        ids.has(concept.id) &&
        ids.has(target) &&
        concept.id !== target
      ) {
        edges.push({ from: concept.id, relation: "Related", to: target });
      }
    }
  }

  return edges;
};

const connectedComponents = (
  ids: readonly string[],
  edges: readonly GraphEdge[]
): readonly (readonly string[])[] => {
  const neighbours = new Map<string, string[]>();

  for (const { from, to } of edges) {
    const fromList = neighbours.get(from) ?? [];
    fromList.push(to);
    neighbours.set(from, fromList);

    const toList = neighbours.get(to) ?? [];
    toList.push(from);
    neighbours.set(to, toList);
  }

  const seen = new Set<string>();
  const components: string[][] = [];

  for (const id of ids) {
    if (seen.has(id) || !neighbours.has(id)) {
      continue;
    }

    const component: string[] = [];
    const queue: string[] = [id];
    seen.add(id);

    while (queue.length > 0) {
      const current = queue.shift() ?? id;
      component.push(current);

      for (const next of neighbours.get(current) ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }

    components.push(component);
  }

  return components;
};

const stepRepulsion = (
  xs: readonly number[],
  ys: readonly number[],
  dx: Float64Array,
  dy: Float64Array,
  ideal: number
) => {
  const count = xs.length;

  for (let a = 0; a < count; a += 1) {
    for (let b = a + 1; b < count; b += 1) {
      const deltaX = (xs[a] ?? 0) - (xs[b] ?? 0);
      const deltaY = (ys[a] ?? 0) - (ys[b] ?? 0);
      const distance = Math.max(0.01, Math.hypot(deltaX, deltaY));
      const force = (ideal * ideal) / distance;
      dx[a] = (dx[a] ?? 0) + (deltaX / distance) * force;
      dy[a] = (dy[a] ?? 0) + (deltaY / distance) * force;
      dx[b] = (dx[b] ?? 0) - (deltaX / distance) * force;
      dy[b] = (dy[b] ?? 0) - (deltaY / distance) * force;
    }
  }
};

const stepAttraction = (
  xs: readonly number[],
  ys: readonly number[],
  dx: Float64Array,
  dy: Float64Array,
  links: readonly (readonly [number, number])[],
  ideal: number
) => {
  for (const [from, to] of links) {
    const deltaX = (xs[from] ?? 0) - (xs[to] ?? 0);
    const deltaY = (ys[from] ?? 0) - (ys[to] ?? 0);
    const distance = Math.max(0.01, Math.hypot(deltaX, deltaY));
    const force = (distance * distance) / ideal;
    dx[from] = (dx[from] ?? 0) - (deltaX / distance) * force;
    dy[from] = (dy[from] ?? 0) - (deltaY / distance) * force;
    dx[to] = (dx[to] ?? 0) + (deltaX / distance) * force;
    dy[to] = (dy[to] ?? 0) + (deltaY / distance) * force;
  }
};

const placeComponent = (
  component: readonly string[],
  edges: readonly GraphEdge[],
  corpus: CorpusSnapshot
): PlacedComponent => {
  const count = component.length;
  const side = Math.sqrt(count * AREA_PER_NODE);
  const ideal = Math.sqrt((side * side) / Math.max(1, count));

  const index = new Map(
    component.map((id, position) => [id, position] as const)
  );

  const links: (readonly [number, number])[] = [];

  for (const edge of edges) {
    const from = index.get(edge.from);
    const to = index.get(edge.to);

    if (from !== undefined && to !== undefined) {
      links.push([from, to] as const);
    }
  }

  const xs = component.map(
    (_id, position) =>
      side / 2 + (side / 3) * Math.cos((2 * Math.PI * position) / count)
  );

  const ys = component.map(
    (_id, position) =>
      side / 2 + (side / 3) * Math.sin((2 * Math.PI * position) / count)
  );

  if (count > 1) {
    for (let iteration = 0; iteration < LAYOUT_ITERATIONS; iteration += 1) {
      const temperature = (side / 10) * (1 - iteration / LAYOUT_ITERATIONS);
      const dx = new Float64Array(count);
      const dy = new Float64Array(count);

      stepRepulsion(xs, ys, dx, dy, ideal);
      stepAttraction(xs, ys, dx, dy, links, ideal);

      for (let a = 0; a < count; a += 1) {
        dx[a] = (dx[a] ?? 0) + (side / 2 - (xs[a] ?? 0)) * GRAVITY * ideal;
        dy[a] = (dy[a] ?? 0) + (side / 2 - (ys[a] ?? 0)) * GRAVITY * ideal;
        const length = Math.max(0.01, Math.hypot(dx[a] ?? 0, dy[a] ?? 0));
        const step = Math.min(length, temperature);
        xs[a] = (xs[a] ?? 0) + ((dx[a] ?? 0) / length) * step;
        ys[a] = (ys[a] ?? 0) + ((dy[a] ?? 0) / length) * step;
      }
    }
  }

  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const span = Math.max(maxX - minX, maxY - minY, 1);

  const target = Math.max(
    GRAPH_MIN_SIZE,
    Math.min(side, GRAPH_WIDTH - 2 * GRAPH_PADDING)
  );

  const scale = target / span;

  const nodes: GraphNode[] = component.map((id, position) => {
    const concept = corpus.concepts.get(id);

    return {
      id,
      isTopConcept:
        (concept?.topConcept ?? false) ||
        corpus.taxonomy.topConcepts.includes(id),
      label: firstNonEmpty(concept?.prefLabel, id),
      x: Math.round(((xs[position] ?? 0) - minX) * scale),
      y: Math.round(((ys[position] ?? 0) - minY) * scale),
    };
  });

  return { nodes, size: Math.round(target) };
};

export const buildConceptGraph = (corpus: CorpusSnapshot): GraphView => {
  const concepts = Arr.sort(
    [...corpus.concepts.values()],
    Order.mapInput(Str.Order, (concept: ConceptRow) => concept.id)
  );

  const ids = concepts.map((concept) => concept.id);
  const idSet = new Set(ids);
  const edges = graphEdgesFor(concepts, idSet);

  const components = Arr.sort(
    connectedComponents(ids, edges),
    Order.mapInput(
      Order.Number,
      (component: readonly string[]) => -component.length
    )
  );

  const placedNodes: GraphNode[] = [];
  let cursorX = GRAPH_PADDING;
  let cursorY = GRAPH_PADDING;
  let rowHeight = 0;

  for (const component of components) {
    const placed = placeComponent(component, edges, corpus);

    if (
      cursorX > GRAPH_PADDING &&
      cursorX + placed.size + GRAPH_PADDING > GRAPH_WIDTH
    ) {
      cursorX = GRAPH_PADDING;
      cursorY += rowHeight + GRAPH_PADDING * 2;
      rowHeight = 0;
    }

    for (const node of placed.nodes) {
      placedNodes.push({
        ...node,
        x: node.x + cursorX,
        y: node.y + cursorY,
      });
    }

    cursorX += placed.size + GRAPH_PADDING * 2;
    rowHeight = Math.max(rowHeight, placed.size);
  }

  const height = Math.max(240, cursorY + rowHeight + GRAPH_PADDING);
  const linkedIds = new Set(placedNodes.map((node) => node.id));
  const unlinkedCount = Math.max(0, concepts.length - linkedIds.size);

  return GraphViewSchema.make({
    edges,
    height,
    nodes: placedNodes,
    unlinkedCount,
    width: GRAPH_WIDTH,
  });
};

export const buildTaxonomyTree = (corpus: CorpusSnapshot): TaxonomyView => {
  const fromTaxonomy = Object.entries(corpus.taxonomy.concepts);

  const nodes: readonly TaxonomyNode[] =
    fromTaxonomy.length > 0
      ? fromTaxonomy.map(([id, concept]) => ({
          id,
          label: firstNonEmpty(concept.prefLabel, id),
          narrower: concept.narrower,
        }))
      : [...corpus.concepts.values()].map((concept) => ({
          id: concept.id,
          label: firstNonEmpty(concept.prefLabel, concept.id),
          narrower: concept.narrower,
        }));

  const hasBroader = new Set(nodes.flatMap((node) => node.narrower));

  const inferredTop = nodes.flatMap((node) =>
    hasBroader.has(node.id) ? [] : [node.id]
  );

  const rawTop =
    corpus.taxonomy.topConcepts.length > 0
      ? corpus.taxonomy.topConcepts
      : inferredTop;

  const labelMap = new Map(nodes.map((node) => [node.id, node.label] as const));

  return TaxonomyViewSchema.make({
    nodes: Arr.sort(
      nodes,
      Order.mapInput(Str.Order, (node: TaxonomyNode) =>
        node.label.toLowerCase()
      )
    ),
    topConcepts: Arr.sort(
      rawTop,
      Order.mapInput(Str.Order, (id: string) =>
        (labelMap.get(id) ?? id).toLowerCase()
      )
    ),
  });
};

export const buildSearchIndex = (
  corpus: CorpusSnapshot,
  config: CorpusConfig
): SearchIndex => {
  const pages = allEntries(corpus, config).map((entry) => {
    const chapterLabels =
      entry.type === "chapter"
        ? config.chapterSearchPrefixes.flatMap((prefix) => [
            prefix,
            `${prefix}: ${entry.title}`,
          ])
        : [];

    const labels = Arr.dedupe([
      entry.title,
      ...chapterLabels,
      ...(corpus.pages.get(entry.id)?.altLabels ?? []),
      ...(corpus.concepts.get(entry.id)?.altLabels ?? []),
      ...(corpus.taxonomy.concepts[entry.id]?.altLabels ?? []),
    ]);

    return { entry, labels };
  });

  const claims: readonly SearchClaim[] = [...corpus.claims.values()].map(
    (claim) => {
      const rendered = renderClaim(corpus, config, claim);

      return {
        id: rendered.id,
        kind: rendered.kind,
        lessonId: rendered.lessonId,
        lessonTitle: rendered.lessonTitle,
        text: rendered.plainText,
        ts: rendered.ts,
        videoUrl: rendered.videoUrl,
      };
    }
  );

  return { claims, pages };
};

const matchesAll = (haystack: string, terms: readonly string[]): boolean =>
  terms.every((term) => haystack.includes(term));

const labelScore = (
  label: string,
  query: string,
  terms: readonly string[]
): number => {
  const lowered = label.toLowerCase();

  if (lowered === query) {
    return 3;
  }

  if (lowered.startsWith(query)) {
    return 2;
  }

  return matchesAll(lowered, terms) ? 1 : 0;
};

export interface SearchOptions {
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export interface SearchResults {
  readonly claims: readonly SearchClaim[];
  readonly pages: readonly SearchHit[];
  readonly totalClaims: number;
  readonly totalPages: number;
}

export const searchCorpusIndex = (
  index: SearchIndex,
  rawQuery: string,
  options?: SearchOptions
): SearchResults => {
  const limit = Math.max(1, Math.min(50, options?.limit ?? 50));
  const offset = Math.max(0, options?.offset ?? 0);
  const query = rawQuery.trim().toLowerCase();
  const terms = query.split(/\s+/u).filter((term) => term !== "");

  if (terms.length === 0) {
    return { claims: [], pages: [], totalClaims: 0, totalPages: 0 };
  }

  const rankedPages: { readonly hit: SearchHit; readonly score: number }[] = [];

  for (const { entry, labels } of index.pages) {
    let bestScore = 0;
    let bestLabel = "";

    for (const label of labels) {
      const score = labelScore(label, query, terms);

      if (score > bestScore) {
        bestScore = score;
        bestLabel = label;
      }
    }

    if (bestScore > 0) {
      rankedPages.push({
        hit: {
          entry,
          matchedLabel: bestLabel === entry.title ? "" : bestLabel,
        },
        score: bestScore,
      });
    }
  }

  const sortedPages = Arr.sort(
    rankedPages,
    Order.combine(
      Order.mapInput(
        Order.Number,
        (ranked: { readonly hit: SearchHit; readonly score: number }) =>
          -ranked.score
      ),
      Order.mapInput(
        byTitle,
        (ranked: { readonly hit: SearchHit; readonly score: number }) =>
          ranked.hit.entry
      )
    )
  );

  const matchingClaims = index.claims.filter((claim) =>
    matchesAll(claim.text.toLowerCase(), terms)
  );

  return {
    claims: matchingClaims.slice(offset, offset + limit),
    pages: sortedPages
      .slice(offset, offset + limit)
      .map((ranked) => ranked.hit),
    totalClaims: matchingClaims.length,
    totalPages: sortedPages.length,
  };
};

const formatChapterPages = (page: PageRow | undefined): string => {
  const start = Predicate.isNumber(page?.frontmatter.pageStart)
    ? page.frontmatter.pageStart
    : 0;

  const end = Predicate.isNumber(page?.frontmatter.pageEnd)
    ? page.frontmatter.pageEnd
    : 0;

  if (start > 0 && end > start) {
    return `pp. ${String(start)}–${String(end)}`;
  }

  return start > 0 ? `p. ${String(start)}` : "";
};

const formatSourceDuration = (
  entry: Entry,
  page: PageRow | undefined,
  lesson: LessonRow | undefined
): string => {
  if (entry.type === "chapter") {
    return formatChapterPages(page);
  }

  return lesson === undefined ? "" : durationLabel(lesson.duration);
};

const resolveLessonView = (
  corpus: CorpusSnapshot,
  config: CorpusConfig,
  entry: Entry,
  page: PageRow | undefined,
  lesson: LessonRow | undefined,
  body: string,
  backlinks: readonly Entry[]
): LessonView => {
  const [before, after] = splitClaimsSection(body);

  const claimIds =
    lesson !== undefined && lesson.claimIds.length > 0
      ? lesson.claimIds
      : [...corpus.claims.values()].flatMap((claim) =>
          claim.lessonId === entry.id ? [claim.id] : []
        );

  const quotes: readonly RenderedQuote[] = corpus.quotes.flatMap((quote) =>
    quote.lessonId === entry.id
      ? [
          {
            text: quote.text,
            ts: quote.ts,
            videoUrl: Option.getOrNull(
              formatVideoUrl(
                lesson === undefined ? "" : String(lesson.vimeoId),
                0,
                config.videoUrlBase
              )
            ),
          },
        ]
      : []
  );

  const frontmatterPrev = Predicate.isString(page?.frontmatter.prev)
    ? page.frontmatter.prev
    : "";

  const frontmatterNext = Predicate.isString(page?.frontmatter.next)
    ? page.frontmatter.next
    : "";

  const prevId = firstNonEmpty(lesson?.prev, frontmatterPrev);
  const nextId = firstNonEmpty(lesson?.next, frontmatterNext);

  return LessonViewSchema.make({
    after,
    backlinks,
    before,
    claims: claimsForIds(corpus, config, claimIds),
    course:
      entry.type === "chapter"
        ? config.chapterGroupLabel
        : courseLabel(lesson?.course ?? "", config),
    duration: formatSourceDuration(entry, page, lesson),
    entry,
    next: nextId === "" ? null : Option.getOrNull(entryFor(corpus, nextId)),
    previous: prevId === "" ? null : Option.getOrNull(entryFor(corpus, prevId)),
    quotes,
    videoUrl: Option.getOrNull(
      formatVideoUrl(
        lesson === undefined ? "" : String(lesson.vimeoId),
        0,
        config.videoUrlBase
      )
    ),
  });
};

const conceptLessonsFor = (
  corpus: CorpusSnapshot,
  concept: ConceptRow | undefined
): readonly RenderedConceptLesson[] => {
  const lessons: RenderedConceptLesson[] = [];

  for (const item of concept?.lessons ?? []) {
    const lessonEntry = entryFor(corpus, item.lessonId);

    if (Option.isSome(lessonEntry)) {
      lessons.push({
        lesson: lessonEntry.value,
        role: item.role,
        ts:
          item.pages.length > 0
            ? item.pages.map((pageNumber) => `p. ${String(pageNumber)}`)
            : item.ts,
      });
    }
  }

  return lessons;
};

const conceptClaimIdsFor = (
  corpus: CorpusSnapshot,
  concept: ConceptRow | undefined,
  conceptId: string
): readonly string[] =>
  concept !== undefined && concept.claimIds.length > 0
    ? concept.claimIds
    : [...corpus.claims.values()].flatMap((claim) =>
        claim.concepts.includes(conceptId) ? [claim.id] : []
      );

const mergeLists = (
  ...lists: readonly (readonly string[] | undefined)[]
): readonly string[] => {
  const combined: string[] = [];

  for (const list of lists) {
    if (list !== undefined) {
      combined.push(...list);
    }
  }

  return Arr.dedupe(combined);
};

const resolveConceptView = (
  corpus: CorpusSnapshot,
  config: CorpusConfig,
  entry: Entry,
  page: PageRow | undefined,
  concept: ConceptRow | undefined,
  body: string,
  backlinks: readonly Entry[],
  unlinked: readonly Entry[]
): ConceptView => {
  const taxonomyEntry = corpus.taxonomy.concepts[entry.id];
  const broaderIds = mergeLists(concept?.broader, taxonomyEntry?.broader);
  const narrowerIds = mergeLists(concept?.narrower, taxonomyEntry?.narrower);
  const relatedIds = mergeLists(concept?.related, taxonomyEntry?.related);

  const matches = mergeLists(
    concept?.exactMatch,
    concept?.closeMatch,
    taxonomyEntry?.exactMatch,
    taxonomyEntry?.closeMatch
  );

  const altLabels = mergeLists(
    page?.altLabels,
    concept?.altLabels,
    taxonomyEntry?.altLabels
  );

  return ConceptViewSchema.make({
    altLabels,
    backlinks,
    body,
    broader: entriesFor(corpus, broaderIds),
    claims: claimsForIds(
      corpus,
      config,
      conceptClaimIdsFor(corpus, concept, entry.id)
    ),
    entry,
    lessons: conceptLessonsFor(corpus, concept),
    matches,
    narrower: entriesFor(corpus, narrowerIds),
    related: entriesFor(corpus, relatedIds),
    unlinked,
  });
};

const resolveArticleView = (
  corpus: CorpusSnapshot,
  entry: Entry,
  page: PageRow | undefined,
  body: string,
  backlinks: readonly Entry[],
  unlinked: readonly Entry[]
): ArticleView => {
  const status = Predicate.isString(page?.frontmatter.status)
    ? page.frontmatter.status
    : "";

  const story = corpus.stories.get(entry.id);
  const relatedConceptIds = story?.concepts ?? [];

  const relatedLessonIds =
    story !== undefined && story.lessonId !== "" ? [story.lessonId] : [];

  return ArticleViewSchema.make({
    altLabels: page?.altLabels ?? [],
    backlinks,
    body,
    concepts: entriesFor(corpus, relatedConceptIds),
    entry,
    lessons: entriesFor(corpus, relatedLessonIds),
    status,
    unlinked,
  });
};

export const resolvePageById = (
  corpus: CorpusSnapshot,
  config: CorpusConfig,
  id: string,
  requestPath: string
): PageView => {
  const maybeEntry = entryFor(corpus, id);

  if (Option.isNone(maybeEntry)) {
    return MissingViewSchema.make({ path: requestPath });
  }

  const entry = maybeEntry.value;
  const page = corpus.pages.get(id);
  const body = stripLeadingHeading(corpus.bodies.get(id) ?? "");

  const backlinks = entriesFor(
    corpus,
    (page?.backlinks ?? []).map(referenceId)
  );

  const unlinked = entriesFor(corpus, (page?.unlinked ?? []).map(referenceId));
  const lesson = corpus.lessons.get(id);

  if (
    lesson !== undefined ||
    entry.type === "lesson" ||
    entry.type === "chapter"
  ) {
    return resolveLessonView(
      corpus,
      config,
      entry,
      page,
      lesson,
      body,
      backlinks
    );
  }

  const concept = corpus.concepts.get(id);

  if (concept !== undefined || entry.type === "concept") {
    return resolveConceptView(
      corpus,
      config,
      entry,
      page,
      concept,
      body,
      backlinks,
      unlinked
    );
  }

  return resolveArticleView(corpus, entry, page, body, backlinks, unlinked);
};

export const resolveHomeView = (
  corpus: CorpusSnapshot,
  config: CorpusConfig
): HomeView =>
  HomeViewSchema.make({
    categories: categoriesFor(corpus, config),
    intro: corpus.llmsTxt,
  });

export const resolveBrowseView = (
  corpus: CorpusSnapshot,
  config: CorpusConfig,
  pageType: string,
  requestPath: string
): PageView => {
  const entries = allEntries(corpus, config).filter(
    (entry) => entry.type === pageType
  );

  if (entries.length === 0 && !config.typeOrder.includes(pageType)) {
    return MissingViewSchema.make({ path: requestPath });
  }

  return BrowseViewSchema.make({
    groups: groupsFor(corpus, config, pageType, entries),
    label: typeLabel(pageType, config),
    pageType,
  });
};

export const resolveSearchView = (
  corpus: CorpusSnapshot,
  config: CorpusConfig,
  rawQuery: string
): SearchView => {
  const index = buildSearchIndex(corpus, config);
  const results = searchCorpusIndex(index, rawQuery);

  return SearchViewSchema.make({
    claims: claimsForIds(
      corpus,
      config,
      results.claims.map((claim) => claim.id)
    ),
    pages: results.pages,
    query: rawQuery,
  });
};

export const healthStatusFor = (corpus: CorpusSnapshot): HealthStatus => ({
  claims: corpus.claims.size,
  concepts: corpus.concepts.size,
  lessons: corpus.lessons.size,
  ok: true,
  pages: corpus.pages.size,
  problems: corpus.problems.length,
  version: corpus.version,
});

export interface SiteMap {
  readonly paths: readonly string[];
  readonly redirects: Readonly<Record<string, string>>;
  readonly sources: Readonly<Record<string, string>>;
}

export const resolveSiteMap = (
  corpus: CorpusSnapshot,
  config: CorpusConfig
): SiteMap => {
  const entries = allEntries(corpus, config);

  const pageTypes = Arr.dedupe([
    ...config.typeOrder,
    ...entries.map((entry) => entry.type),
  ]);

  const paths = [
    "/",
    "/taxonomy",
    "/graph",
    "/search",
    ...pageTypes.map((pageType) => `/browse/${encodeURIComponent(pageType)}`),
    ...entries.map((entry) => wikiLinkPath(entry.id)),
  ];

  const sourceEntries: (readonly [string, string])[] = [];

  for (const entry of entries) {
    const source = firstNonEmpty(
      corpus.pages.get(entry.id)?.path,
      corpus.lessons.get(entry.id)?.path,
      corpus.concepts.get(entry.id)?.path
    );

    if (source !== "") {
      sourceEntries.push([wikiLinkPath(entry.id), source] as const);
    }
  }

  const redirectEntries: (readonly [string, string])[] = [];

  for (const alias of corpus.aliases.keys()) {
    const canonical = canonicalId(corpus, alias);

    if (Option.isSome(canonical)) {
      redirectEntries.push([
        wikiLinkPath(alias),
        wikiLinkPath(canonical.value),
      ] as const);
    }
  }

  return {
    paths,
    redirects: Object.fromEntries(redirectEntries),
    sources: Object.fromEntries(sourceEntries),
  };
};

export interface PageCitationTarget {
  readonly claimId: Option.Option<string>;
  readonly lessonId: string;
}

export const pageCitationFor = (
  corpus: CorpusSnapshot,
  prefix: string,
  pageNumber: number
): Option.Option<PageCitationTarget> => {
  if (prefix === "") {
    return Option.none();
  }

  const normalizedPrefix = `${prefix.toLowerCase()}-`;

  for (const claim of corpus.claims.values()) {
    if (
      claim.page === pageNumber &&
      claim.lessonId.toLowerCase().startsWith(normalizedPrefix)
    ) {
      return Option.some({
        claimId: Option.some(claim.id),
        lessonId: claim.lessonId,
      });
    }
  }

  for (const page of corpus.pages.values()) {
    if (!page.id.toLowerCase().startsWith(normalizedPrefix)) {
      continue;
    }

    const start = page.frontmatter.pageStart;
    const end = page.frontmatter.pageEnd;

    if (
      Predicate.isNumber(start) &&
      Predicate.isNumber(end) &&
      pageNumber >= start &&
      pageNumber <= end
    ) {
      return Option.some({ claimId: Option.none(), lessonId: page.id });
    }
  }

  return Option.none();
};

export const claimsForConcept = (
  corpus: CorpusSnapshot,
  config: CorpusConfig,
  conceptId: string
): readonly RenderedClaim[] => {
  const concept = corpus.concepts.get(conceptId);

  const ids = pipe(
    concept?.claimIds ?? [],
    Arr.appendAll(
      [...corpus.claims.values()].flatMap((claim) =>
        claim.concepts.includes(conceptId) ? [claim.id] : []
      )
    ),
    Arr.dedupe
  );

  return claimsForIds(corpus, config, ids);
};
