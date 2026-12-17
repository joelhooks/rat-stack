import { Effect, Schema } from "effect";

export { CorpusAccessDenied } from "./errors/corpus-access-denied.js";

export { CorpusLoadError } from "./errors/corpus-load-error.js";

export { InvalidSessionToken } from "./errors/invalid-session-token.js";

export { PrivateWikiUnavailable } from "./errors/private-wiki-unavailable.js";

export { UnknownCorpusPage } from "./errors/unknown-corpus-page.js";

const withDefault = <S extends Schema.Top>(
  schema: S,
  defaultValue: S["Encoded"]
) => schema.pipe(Schema.withDecodingDefault(Effect.succeed(defaultValue)));

const Text = withDefault(Schema.String, "");

const Texts = withDefault(Schema.Array(Schema.String), []);

const Count = withDefault(Schema.Finite, 0);

const StringOrNumber = Schema.Union([Schema.String, Schema.Finite]);

export const IdReferenceSchema = Schema.Union([
  Schema.String,
  Schema.Struct({ id: Schema.String }),
]);

export type IdReference = typeof IdReferenceSchema.Type;

const IdReferences = withDefault(Schema.Array(IdReferenceSchema), []);

export const PageRowSchema = Schema.Struct({
  altLabels: Texts,
  backlinks: IdReferences,
  frontmatter: withDefault(Schema.Record(Schema.String, Schema.Json), {}),
  id: Schema.String,
  links: IdReferences,
  path: Text,
  summary: Text,
  title: Text,
  type: Text,
  unlinked: IdReferences,
});

export type PageRow = typeof PageRowSchema.Type;

export const LessonRowSchema = Schema.Struct({
  claimIds: Texts,
  course: Text,
  defines: Texts,
  duration: Count,
  id: Schema.String,
  mentions: Texts,
  next: Text,
  order: Count,
  path: Text,
  prev: Text,
  summary: Text,
  tells: Texts,
  title: Text,
  uses: Texts,
  vimeoId: withDefault(StringOrNumber, ""),
});

export type LessonRow = typeof LessonRowSchema.Type;

export const ConceptLessonRowSchema = Schema.Struct({
  lessonId: Schema.String,
  pages: withDefault(Schema.Array(Schema.Finite), []),
  role: Text,
  ts: Texts,
});

export type ConceptLessonRow = typeof ConceptLessonRowSchema.Type;

export const ConceptRowSchema = Schema.Struct({
  altLabels: Texts,
  broader: Texts,
  claimIds: Texts,
  closeMatch: Texts,
  definition: Text,
  definitionCite: Text,
  exactMatch: Texts,
  id: Schema.String,
  lessons: withDefault(Schema.Array(ConceptLessonRowSchema), []),
  narrower: Texts,
  path: Text,
  prefLabel: Text,
  related: Texts,
  scopeNote: Text,
  topConcept: withDefault(Schema.Boolean, false),
});

export type ConceptRow = typeof ConceptRowSchema.Type;

export const ClaimRowSchema = Schema.Struct({
  citedBy: Texts,
  concepts: Texts,
  id: Schema.String,
  kind: Text,
  lessonId: Text,
  page: Count,
  seconds: Count,
  text: Text,
  ts: Text,
});

export type ClaimRow = typeof ClaimRowSchema.Type;

export const StoryRowSchema = Schema.Struct({
  concepts: Texts,
  entities: Texts,
  id: Schema.String,
  lessonId: Text,
  text: Text,
  title: Text,
  ts: Texts,
});

export type StoryRow = typeof StoryRowSchema.Type;

export const EdgeRowSchema = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  type: Text,
  via: Text,
});

export type EdgeRow = typeof EdgeRowSchema.Type;

export const QuoteRowSchema = Schema.Struct({
  lessonId: Schema.String,
  text: Text,
  ts: Text,
});

export type QuoteRow = typeof QuoteRowSchema.Type;

export const TaxonomyConceptSchema = Schema.Struct({
  altLabels: Texts,
  broader: Texts,
  closeMatch: Texts,
  definition: Text,
  exactMatch: Texts,
  narrower: Texts,
  prefLabel: Text,
  related: Texts,
  scopeNote: Text,
});

export type TaxonomyConcept = typeof TaxonomyConceptSchema.Type;

export const TaxonomySchema = Schema.Struct({
  concepts: withDefault(
    Schema.Record(Schema.String, TaxonomyConceptSchema),
    {}
  ),
  scheme: withDefault(Schema.NullOr(Schema.Json), null),
  topConcepts: Texts,
});

export type Taxonomy = typeof TaxonomySchema.Type;

export const EntrySchema = Schema.Struct({
  id: Schema.String,
  summary: Schema.String,
  title: Schema.String,
  type: Schema.String,
});

export type Entry = typeof EntrySchema.Type;

export const CategoryGroupSchema = Schema.Struct({
  entries: Schema.Array(EntrySchema),
  label: Schema.String,
});

export type CategoryGroup = typeof CategoryGroupSchema.Type;

export const CategorySchema = Schema.Struct({
  groups: Schema.Array(CategoryGroupSchema),
  label: Schema.String,
  pageType: Schema.String,
});

export type Category = typeof CategorySchema.Type;

export const RenderedClaimSchema = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  lessonId: Schema.String,
  lessonTitle: Schema.String,
  plainText: Schema.String,
  text: Schema.String,
  ts: Schema.String,
  videoUrl: Schema.NullOr(Schema.String),
});

export type RenderedClaim = typeof RenderedClaimSchema.Type;

export const RenderedQuoteSchema = Schema.Struct({
  text: Schema.String,
  ts: Schema.String,
  videoUrl: Schema.NullOr(Schema.String),
});

export type RenderedQuote = typeof RenderedQuoteSchema.Type;

export const RenderedConceptLessonSchema = Schema.Struct({
  lesson: EntrySchema,
  role: Schema.String,
  ts: Schema.Array(Schema.String),
});

export type RenderedConceptLesson = typeof RenderedConceptLessonSchema.Type;

export const TaxonomyNodeSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  narrower: Schema.Array(Schema.String),
});

export type TaxonomyNode = typeof TaxonomyNodeSchema.Type;

export const GraphNodeSchema = Schema.Struct({
  id: Schema.String,
  isTopConcept: Schema.Boolean,
  label: Schema.String,
  x: Schema.Finite,
  y: Schema.Finite,
});

export type GraphNode = typeof GraphNodeSchema.Type;

export const GraphEdgeSchema = Schema.Struct({
  from: Schema.String,
  relation: Schema.Literals(["Broader", "Related"]),
  to: Schema.String,
});

export type GraphEdge = typeof GraphEdgeSchema.Type;

export const SearchHitSchema = Schema.Struct({
  entry: EntrySchema,
  matchedLabel: Schema.String,
});

export type SearchHit = typeof SearchHitSchema.Type;

export const SearchPageSchema = Schema.Struct({
  entry: EntrySchema,
  labels: Schema.Array(Schema.String),
});

export type SearchPage = typeof SearchPageSchema.Type;

export const SearchClaimSchema = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  lessonId: Schema.String,
  lessonTitle: Schema.String,
  text: Schema.String,
  ts: Schema.String,
  videoUrl: Schema.NullOr(Schema.String),
});

export type SearchClaim = typeof SearchClaimSchema.Type;

export const SearchIndexSchema = Schema.Struct({
  claims: Schema.Array(SearchClaimSchema),
  pages: Schema.Array(SearchPageSchema),
});

export type SearchIndex = typeof SearchIndexSchema.Type;

export const HomeViewSchema = Schema.TaggedStruct("Home", {
  categories: Schema.Array(CategorySchema),
  intro: Schema.String,
});

export type HomeView = typeof HomeViewSchema.Type;

export const LessonViewSchema = Schema.TaggedStruct("Lesson", {
  after: Schema.String,
  backlinks: Schema.Array(EntrySchema),
  before: Schema.String,
  claims: Schema.Array(RenderedClaimSchema),
  course: Schema.String,
  duration: Schema.String,
  entry: EntrySchema,
  next: Schema.NullOr(EntrySchema),
  previous: Schema.NullOr(EntrySchema),
  quotes: Schema.Array(RenderedQuoteSchema),
  videoUrl: Schema.NullOr(Schema.String),
});

export type LessonView = typeof LessonViewSchema.Type;

export const ConceptViewSchema = Schema.TaggedStruct("Concept", {
  altLabels: Schema.Array(Schema.String),
  backlinks: Schema.Array(EntrySchema),
  body: Schema.String,
  broader: Schema.Array(EntrySchema),
  claims: Schema.Array(RenderedClaimSchema),
  entry: EntrySchema,
  lessons: Schema.Array(RenderedConceptLessonSchema),
  matches: Schema.Array(Schema.String),
  narrower: Schema.Array(EntrySchema),
  related: Schema.Array(EntrySchema),
  unlinked: Schema.Array(EntrySchema),
});

export type ConceptView = typeof ConceptViewSchema.Type;

export const ArticleViewSchema = Schema.TaggedStruct("Article", {
  altLabels: Schema.Array(Schema.String),
  backlinks: Schema.Array(EntrySchema),
  body: Schema.String,
  concepts: Schema.Array(EntrySchema),
  entry: EntrySchema,
  lessons: Schema.Array(EntrySchema),
  status: Schema.String,
  unlinked: Schema.Array(EntrySchema),
});

export type ArticleView = typeof ArticleViewSchema.Type;

export const BrowseViewSchema = Schema.TaggedStruct("Browse", {
  groups: Schema.Array(CategoryGroupSchema),
  label: Schema.String,
  pageType: Schema.String,
});

export type BrowseView = typeof BrowseViewSchema.Type;

export const TaxonomyViewSchema = Schema.TaggedStruct("Taxonomy", {
  nodes: Schema.Array(TaxonomyNodeSchema),
  topConcepts: Schema.Array(Schema.String),
});

export type TaxonomyView = typeof TaxonomyViewSchema.Type;

export const GraphViewSchema = Schema.TaggedStruct("Graph", {
  edges: Schema.Array(GraphEdgeSchema),
  height: Schema.Finite,
  nodes: Schema.Array(GraphNodeSchema),
  unlinkedCount: Schema.Natural,
  width: Schema.Finite,
});

export type GraphView = typeof GraphViewSchema.Type;

export const SearchViewSchema = Schema.TaggedStruct("Search", {
  claims: Schema.Array(RenderedClaimSchema),
  pages: Schema.Array(SearchHitSchema),
  query: Schema.String,
});

export type SearchView = typeof SearchViewSchema.Type;

export const MissingViewSchema = Schema.TaggedStruct("Missing", {
  path: Schema.String,
});

export type MissingView = typeof MissingViewSchema.Type;

export const PageViewSchema = Schema.Union([
  HomeViewSchema,
  LessonViewSchema,
  ConceptViewSchema,
  ArticleViewSchema,
  BrowseViewSchema,
  TaxonomyViewSchema,
  GraphViewSchema,
  SearchViewSchema,
  MissingViewSchema,
]);

export type PageView = typeof PageViewSchema.Type;

export const HealthStatusSchema = Schema.Struct({
  claims: Schema.Natural,
  concepts: Schema.Natural,
  lessons: Schema.Natural,
  ok: Schema.Boolean,
  pages: Schema.Natural,
  problems: Schema.Natural,
  version: Schema.String,
});

export type HealthStatus = typeof HealthStatusSchema.Type;

export interface CorpusConfig {
  readonly brand: string;
  readonly chapterGroupLabel: string;
  readonly chapterSearchPrefixes: readonly string[];
  readonly courseLabels: Readonly<Record<string, string>>;
  readonly hiddenTypes: readonly string[];
  readonly pageCitationPrefix: string;
  readonly subtitle: string;
  readonly title: string;
  readonly typeLabels: Readonly<Record<string, string>>;
  readonly typeOrder: readonly string[];
  readonly videoUrlBase: string;
}

export interface CorpusSources {
  readonly aliasesJson?: string | undefined;
  readonly bodies?: ReadonlyMap<string, string> | undefined;
  readonly claimsJsonl?: string | undefined;
  readonly conceptsJsonl?: string | undefined;
  readonly edgesJsonl?: string | undefined;
  readonly lessonsJsonl?: string | undefined;
  readonly llmsFullTxt?: string | undefined;
  readonly llmsTxt?: string | undefined;
  readonly pagesJsonl?: string | undefined;
  readonly quotesJsonl?: string | undefined;
  readonly storiesJsonl?: string | undefined;
  readonly taxonomyJson?: string | undefined;
  readonly version?: string | undefined;
}

export interface CorpusSnapshot {
  readonly aliases: ReadonlyMap<string, string>;
  readonly bodies: ReadonlyMap<string, string>;
  readonly claims: ReadonlyMap<string, ClaimRow>;
  readonly concepts: ReadonlyMap<string, ConceptRow>;
  readonly edges: readonly EdgeRow[];
  readonly lessons: ReadonlyMap<string, LessonRow>;
  readonly llmsFullTxt: string;
  readonly llmsTxt: string;
  readonly pages: ReadonlyMap<string, PageRow>;
  readonly problems: readonly string[];
  readonly quotes: readonly QuoteRow[];
  readonly stories: ReadonlyMap<string, StoryRow>;
  readonly taxonomy: Taxonomy;
  readonly version: string;
}
