import { defineContract } from "@rat-stack/capability/contract";
import { Schema } from "effect";

import { AssetReadError } from "./asset-read-error.js";
import {
  CafeNewsList,
  CafeNewsQuery,
  CafePeopleForList,
  CafePeopleForQuery,
  CafePeopleList,
  CafePeopleMatches,
  CafePeopleQuery,
  CafePeopleSearchQuery,
  CafeProfile,
  CafeProjectList,
  CafeProjectQuery,
} from "./cafe.js";
import { CommunityNeighborhood, CommunityQuery } from "./community-graph.js";
import { LoreEdgeKind } from "./lore-edge-kind.js";
import { NoPath } from "./no-path.js";
import { SiteNeighborhood, SiteQuery } from "./site-graph.js";
import { FileStatsError, FileStatsSchema } from "./stats.js";
import { UnknownPage } from "./unknown-page.js";
import { UnknownPerson } from "./unknown-person.js";
import { UnknownPrompt } from "./unknown-prompt.js";

export {
  getFlagContract,
  listFlagsContract,
  flipFeatureFlagContract,
  recordFlagEvidenceContract,
  readFlagLedgerContract,
} from "./flag-contracts.js";

export { sendFeedbackContract } from "./feedback-contracts.js";

export {
  suggestionContracts,
  suggestLoreContract,
  suggestNewsContract,
  suggestPersonContract,
  suggestProjectContract,
  suggestVideoContract,
} from "./suggest-contracts.js";

export {
  requestSwagContract,
  swagRequestContract,
  swagStockContract,
  swagWallContract,
} from "./swag-contracts.js";

export { UnknownPrompt } from "./unknown-prompt.js";

export { UnknownPerson } from "./unknown-person.js";

export { AssetReadError } from "./asset-read-error.js";

export {
  CAFE_AGE_DAYS_PER_POINT,
  CAFE_AUTHOR_MINIMUM,
  CAFE_DEFAULT_EDITORIAL,
  CAFE_DEFAULT_SUBSTANCE,
  CAFE_DIVERSITY_PENALTY,
  CAFE_EDITORIAL_MAX,
  CAFE_MIDRANK_SHARE,
  CAFE_NEUTRAL_PERCENTILE,
  CAFE_PEER_LIMIT,
  CAFE_PEER_POINTS,
  CAFE_POPULARITY_POINTS,
  CAFE_TOPIC_PENALTY,
  AvatarPath,
  CafeAuthor,
  CafeData,
  CafeEngagement,
  CafeEvidence,
  CafeFact,
  CafeHandle,
  CafeHandleKind,
  CafeInterest,
  CafeLetter,
  CafeNewsItem,
  CafeNewsKind,
  CafeNewsList,
  CafeNewsQuery,
  CafeNewsSort,
  CafePackageFact,
  CafePeopleForList,
  CafePeopleForQuery,
  CafePeopleList,
  CafePeopleMatches,
  CafePeopleQuery,
  CafePeopleSearchQuery,
  CafePerson,
  CafePersonEntry,
  CafePersonKind,
  CafePersonRepo,
  CafePersonSummary,
  CafeProfile,
  CafeProject,
  CafeProjectList,
  CafeProjectQuery,
  CafeProjectSort,
  CafeReply,
  CafeStackEvidence,
  CafeStory,
  CafeThread,
  CafeTopic,
  CafeTopicFact,
  CafeVideo,
  GithubLogin,
  HttpsUrl,
  IsoDate,
  OneLine,
  PackageName,
  PersonId,
  RankedCafeNewsItem,
  RepoName,
  ReplyText,
  XHandle,
  XStatusUrl,
  cafeDomain,
  cafeLetterInitial,
  cafeLetters,
  cafeRankedAt,
  cafeSubstancePoints,
  filterCafeProjects,
  githubProfileUrl,
  rankCafeNews,
  selectCafeNews,
  selectCafeProjects,
  sortCafeNewsNewest,
  sortCafeProjects,
  verifiedLetters,
  xProfileUrl,
} from "./cafe.js";

export type {
  CafeDataValue,
  CafeEngagementValue,
  CafeLetterValue,
  CafeNewsItemValue,
  CafeNewsRowValue,
  CafeNewsKindValue,
  CafePersonValue,
  CafeProfileValue,
  CafeProjectValue,
  IsoDateValue,
  RankedCafeNewsItemValue,
} from "./cafe.js";

export {
  CardSchema,
  ConceptProgressSchema,
  LearnContextSchema,
  LearnDepthSchema,
  LearnEventSchema,
  LearnPreferencesSchema,
  ProgressSchema,
} from "./learn-model.js";

export {
  learnCardContract,
  learnDeckContract,
  learnNextContract,
  learnPreferencesContract,
  learnRecordContract,
  learnSetPreferencesContract,
} from "./learn-contracts.js";

export {
  learnFeedbackContract,
  learnFeedbackPollContract,
  learnFeedbackStartContract,
} from "./learn-feedback.js";

export { NoPath } from "./no-path.js";

export {
  currentVideoContract,
  SeekOutOfRange,
  seekVideoContract,
  TubeVideoDetails,
  tubePageContracts,
} from "./tube-page-contracts.js";

export { UnknownPage } from "./unknown-page.js";

export const ContentKind = Schema.Literals([
  "law",
  "skill",
  "lore",
  "prompt",
  "video",
  "term",
  "person",
]);

export type ContentKindValue = typeof ContentKind.Type;

export const contentKindLabels = {
  law: "repository law",
  lore: "lore and systems pages",
  person: "All Stars profiles",
  prompt: "copyable prompts",
  skill: "skills",
  term: "glossary terms",
  video: "RatTube videos",
} as const satisfies Record<ContentKindValue, string>;

const contentKindList = ContentKind.literals
  .map((kind) => `${contentKindLabels[kind]} (\`${kind}\`)`)
  .join(", ");

export const SearchMatch = Schema.Struct({
  description: Schema.String,
  digest: Schema.String,
  excerpt: Schema.String,
  id: Schema.String,
  kind: ContentKind,
  routePath: Schema.String,
  score: Schema.Finite,
  title: Schema.String,
});

export const SearchOutput = Schema.Struct({
  matches: Schema.Array(SearchMatch),
  total: Schema.Finite.annotate({
    description: "Every match before limit was applied.",
  }),
});

export const ReadOutput = Schema.Struct({
  description: Schema.String,
  digest: Schema.String,
  id: Schema.String,
  kind: ContentKind,
  routePath: Schema.String,
  sourcePath: Schema.String,
  text: Schema.String,
  title: Schema.String,
});

export class ResourceNotFound extends Schema.TaggedError<
  ResourceNotFound,
  { readonly brand: unique symbol }
>()("ResourceNotFound", {
  id: Schema.String,
  message: Schema.String,
}) {}

export const LoreGroup = Schema.Literals([
  "idea",
  "concept",
  "source",
  "person",
  "system",
]);

export const LorePageReference = Schema.Struct({
  group: Schema.String,
  id: Schema.String,
  title: Schema.String,
  url: Schema.String,
});

export const LoreNode = Schema.Struct({
  description: Schema.String,
  group: Schema.Literals([
    ...LoreGroup.literals,
    "skill",
    "law",
    "prompt",
    "term",
    "video",
    "implementation",
    "test",
    "rule",
  ]),
  id: Schema.String,
  slug: Schema.String,
  terms: Schema.Array(Schema.String),
  title: Schema.String,
  url: Schema.String,
});

export { LoreEdgeKind } from "./lore-edge-kind.js";

export const LoreEdge = Schema.Struct({
  excerpt: Schema.optional(Schema.String),
  from: LorePageReference,
  kind: LoreEdgeKind,
  to: LorePageReference,
});

export const BacklinksOutput = Schema.Struct({
  backlinks: Schema.Array(
    Schema.Struct({
      kind: LoreEdgeKind,
      page: LorePageReference,
    })
  ),
});

export const NeighborsOutput = Schema.Struct({
  neighbors: Schema.Array(
    Schema.Struct({
      distance: Schema.Finite,
      node: LoreNode,
    })
  ),
});

export const MentionsOutput = Schema.Struct({
  mentions: Schema.Array(
    Schema.Struct({
      excerpt: Schema.String,
      page: LorePageReference,
    })
  ),
});

export const LorePathOutput = Schema.Struct({
  edges: Schema.Array(LoreEdge),
  nodes: Schema.Array(LoreNode),
});

export const backlinksContract = defineContract("backlinks", {
  guide: { example: { slug: "cartridges" } },
  annotations: { idempotent: true, readOnly: true },
  description: "List incoming links by slug or search id",
  failure: Schema.Union([UnknownPage, AssetReadError]),
  input: Schema.Struct({ slug: Schema.String }),
  output: BacklinksOutput,
});

export const neighborsContract = defineContract("neighbors", {
  guide: { example: { depth: 1, slug: "cartridges" } },
  annotations: { idempotent: true, readOnly: true },
  description: "Explore one or two hops from a slug or search id",
  failure: Schema.Union([UnknownPage, AssetReadError]),
  input: Schema.Struct({
    depth: Schema.Literals([1, 2]),
    slug: Schema.String,
  }),
  output: NeighborsOutput,
});

export const mentionsContract = defineContract("mentions", {
  guide: { example: { slug: "cartridges" } },
  annotations: { idempotent: true, readOnly: true },
  description: "Show unlinked mentions with excerpts",
  failure: Schema.Union([UnknownPage, AssetReadError]),
  input: Schema.Struct({ slug: Schema.String }),
  output: MentionsOutput,
});

export const pathContract = defineContract("path", {
  guide: { example: { from: "cartridges", to: "effect-basics" } },
  annotations: { idempotent: true, readOnly: true },
  description: "Find the shortest path between slugs or search ids",
  failure: Schema.Union([UnknownPage, NoPath, AssetReadError]),
  input: Schema.Struct({ from: Schema.String, to: Schema.String }),
  output: LorePathOutput,
});

export const inspectFileContract = defineContract("inspectFile", {
  annotations: { idempotent: true, readOnly: true },
  description: "Count bytes, characters, words, and lines in a file",
  failure: FileStatsError,
  input: Schema.Struct({
    path: Schema.String.annotate({ description: "File to inspect" }),
  }),
  output: FileStatsSchema,
});

export const PromptSlug = Schema.String.check(
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)
);

export const PromptSummary = Schema.Struct({
  credit: Schema.String,
  description: Schema.String.check(Schema.isPattern(/\S/u)),
  slug: PromptSlug,
  title: Schema.String.check(Schema.isPattern(/\S/u)),
});

export const Prompt = Schema.Struct({
  ...PromptSummary.fields,
  body: Schema.String.check(Schema.isPattern(/\S/u)),
});

export const listPromptsContract = defineContract("listPrompts", {
  annotations: { idempotent: true, readOnly: true },
  description:
    "List copyable prompts: text you paste into an agent. Skills are separate; MCP prompts/list serves those.",
  failure: AssetReadError,
  input: Schema.Struct({}),
  output: Schema.Struct({ prompts: Schema.Array(PromptSummary) }),
});

export const getPromptContract = defineContract("getPrompt", {
  guide: {
    example: { slug: "hill-climb" },
    job: "Get a copyable agent prompt",
  },
  annotations: { idempotent: true, readOnly: true },
  description:
    "Read one copyable prompt by slug, with its full text to paste into an agent.",
  failure: Schema.Union([UnknownPrompt, AssetReadError]),
  input: Schema.Struct({ slug: PromptSlug }),
  output: Prompt,
});

export const listCafeNewsContract = defineContract("listCafeNews", {
  guide: {
    example: { limit: 5, sort: "newest" },
    job: "Latest stack news",
  },
  annotations: { idempotent: true, readOnly: true },
  description:
    "List Ratstack news: Cloudflare, Alchemy, Foldkit and Effect releases, posts, videos, launches and X threads. Sort by interest rank or newest, and filter by kind. Each reviewed entry includes its reason for appearing.",
  failure: AssetReadError,
  input: CafeNewsQuery,
  output: CafeNewsList,
});

export const listCafeProjectsContract = defineContract("listCafeProjects", {
  guide: {
    example: { limit: 5 },
    job: "Projects built on the stack",
  },
  annotations: { idempotent: true, readOnly: true },
  description:
    "List reviewed projects built with Cloudflare, Alchemy, Foldkit and Effect, with per-letter stack evidence. Filter to projects that use every given letter and sort by last update or stars.",
  failure: AssetReadError,
  input: CafeProjectQuery,
  output: CafeProjectList,
});

export const communityNeighborsContract = defineContract("communityNeighbors", {
  guide: { example: { nodeId: "profile:devinjameson", limit: 5 } },
  annotations: { readOnly: true, idempotent: true },
  description:
    "Follow cited community relationships. Start with profile:<id> from listPeople, then pass a neighbor id. Filter by relation and continue with nextOffset.",
  input: CommunityQuery,
  output: CommunityNeighborhood,
  failure: Schema.Union([ResourceNotFound, AssetReadError]),
});

export const siteNeighborsContract = defineContract("siteNeighbors", {
  guide: {
    example: { nodeId: "/lore/init-runs-twice", limit: 5 },
    measure: false,
  },
  annotations: { readOnly: true, idempotent: true },
  description:
    "Follow cited site edges from a canonical node ID or route. Filter by direction and relation. Pass nextOffset as offset to continue (default 20, maximum 50).",
  input: SiteQuery,
  output: SiteNeighborhood,
  failure: Schema.Union([ResourceNotFound, AssetReadError]),
});

export const listPeopleContract = defineContract("listPeople", {
  guide: { example: { limit: 5 } },
  annotations: { idempotent: true, readOnly: true },
  description:
    "List Ratstack all stars: people and channels with public work with Cloudflare, Alchemy, Foldkit or Effect, with stable ids for readPerson.",
  failure: AssetReadError,
  input: CafePeopleQuery,
  output: CafePeopleList,
});

export const listChannelsContract = defineContract("listChannels", {
  guide: { example: { limit: 5 } },
  annotations: { idempotent: true, readOnly: true },
  description:
    "List Ratstack all-star channels: YouTube channels, GitHub orgs and blogs.",
  failure: AssetReadError,
  input: Schema.Struct({ limit: CafePeopleQuery.fields.limit }),
  output: CafePeopleList,
});

export const readPersonContract = defineContract("readPerson", {
  guide: { example: { id: "acoyfellow" } },
  annotations: { idempotent: true, readOnly: true },
  description:
    "Read one Ratstack all-star profile by id. Every fact has a source URL and a verified date; newsRows are newest first.",
  failure: Schema.Union([UnknownPerson, AssetReadError]),
  input: Schema.Struct({ id: Schema.String }),
  output: CafeProfile,
});

export const searchPeopleContract = defineContract("searchPeople", {
  guide: {
    example: { limit: 5, query: "durable objects" },
    job: "Find a person by topic",
  },
  annotations: { idempotent: true, readOnly: true },
  description:
    "Search Ratstack all stars by name, handle, topic, package, repo, bio or video words. Returns 10 matches unless limit says otherwise; total counts them all.",
  failure: AssetReadError,
  input: CafePeopleSearchQuery,
  output: CafePeopleMatches,
});

export const peopleForContract = defineContract("peopleFor", {
  guide: { example: { terms: ["effect"] } },
  annotations: { idempotent: true, readOnly: true },
  description:
    'Find Ratstack all stars whose topics or packages cover every term, such as ["foldkit", "d1"], with sourced evidence. Returns 10 people unless limit says otherwise; total counts them all.',
  failure: AssetReadError,
  input: CafePeopleForQuery,
  output: CafePeopleForList,
});

export const searchContract = defineContract("search", {
  guide: {
    example: { limit: 5, query: "cartridges" },
    job: "Find a page by topic",
  },
  annotations: { idempotent: true, readOnly: true, title: "Search Rat Stack" },
  description: `Search ${contentKindList}. Returns stable resource ids for read; total counts every match before limit.`,
  failure: AssetReadError,
  input: Schema.Struct({
    kind: Schema.optional(ContentKind),
    limit: Schema.optional(Schema.Finite),
    query: Schema.String,
  }),
  output: SearchOutput,
});

export const readContract = defineContract("read", {
  guide: {
    example: { id: "ratstack://lore/cartridges" },
    job: "Read one page by search id",
  },
  annotations: {
    idempotent: true,
    readOnly: true,
    title: "Read a Rat Stack document",
  },
  description:
    "Read one document by the resource id or route path search returned. Text has no page banner or backlink lists; its last line counts backlinks and names the backlinks call.",
  failure: Schema.Union([ResourceNotFound, AssetReadError]),
  input: Schema.Struct({ id: Schema.String }),
  output: ReadOutput,
});

export { CommunityIndex, Relation, adjacent } from "./community-graph.js";

export type { NodeValue } from "./community-graph.js";
