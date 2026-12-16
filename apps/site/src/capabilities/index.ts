import { toExecuteCapability } from "@rat-stack/capability/code-mode/execute";
import {
  listCafeNews,
  listCafeProjects,
  peopleCapabilities,
} from "@rat-stack/core/cafe-directory";
import { agentFeedbackCapabilities } from "@rat-stack/core/feedback";
import { flagCapabilities } from "@rat-stack/core/flag-capabilities";
import type { Flags } from "@rat-stack/core/flags";
import { joinInterest } from "@rat-stack/core/join-interest";
import { getPrompt, listPrompts } from "@rat-stack/core/prompts";
import { suggestionCapabilities } from "@rat-stack/core/suggest";
import {
  swagReadCapabilities,
  swagWriteCapabilities,
} from "@rat-stack/core/swag";
import { feedbackCapabilities } from "@rat-stack/learn/feedback-capabilities";
import { Layer } from "effect";

import { cafeDirectoryLayer } from "../cafe-directory.js";
import { ContentStore } from "../content-store.js";
import { flagsLayer } from "../flags.js";
import { promptLibraryLayer } from "../prompt-library.js";
import { communityNeighbors } from "./community.js";
import { learnCapabilities, learnLayer } from "./learn.js";
import { backlinks, mentions, neighbors, path } from "./lore.js";
import { read } from "./read.js";
import { search } from "./search.js";
import { siteNeighbors } from "./site-graph.js";

export { read } from "./read.js";

export {
  listCafeNews,
  listCafeProjects,
  listPeople,
  readPerson,
} from "@rat-stack/core/cafe-directory";

export { backlinks, mentions, neighbors, path } from "./lore.js";

export {
  BacklinksOutput,
  LoreEdge,
  LoreEdgeKind,
  LoreGroup,
  LoreNode,
  LorePageReference,
  LorePathOutput,
  MentionsOutput,
  NeighborsOutput,
  NoPath,
  UnknownPage,
  ReadOutput,
  ResourceNotFound,
  SearchMatch,
  SearchOutput,
} from "@rat-stack/core/contracts";

export { search } from "./search.js";

export const readerCapabilities = [
  ...flagCapabilities,
  listPrompts,
  getPrompt,
  search,
  read,
  backlinks,
  neighbors,
  mentions,
  path,
  listCafeNews,
  listCafeProjects,
  ...peopleCapabilities,
  communityNeighbors,
  siteNeighbors,
  ...swagReadCapabilities,
] as const;

export const contentCapabilities = [
  ...readerCapabilities,
  ...learnCapabilities,
] as const;

export const contentLayerWithFlags = <E, R>(
  selectedFlags: Layer.Layer<Flags, E, R>
) =>
  Layer.mergeAll(
    learnLayer,
    promptLibraryLayer,
    cafeDirectoryLayer,
    selectedFlags.pipe(Layer.orDie)
  ).pipe(Layer.provideMerge(ContentStore.layer));

export const contentLayer = contentLayerWithFlags(flagsLayer);

const generatedExecuteProjection = toExecuteCapability(contentCapabilities, {
  declarations: "signatures",
});

const executeDescription = [
  generatedExecuteProjection.capability.contract.description,
  "",
  "Imports, exports, and `fetch` are unavailable. Pass the program in the `code` argument. Example:",
  "",
  "```js",
  'const found = await tools.search({ query: "capability", limit: 1 });',
  "return await tools.read({ id: found.matches[0].id });",
  "```",
].join("\n");

export const execute = {
  ...generatedExecuteProjection.capability,
  contract: {
    ...generatedExecuteProjection.capability.contract,
    description: executeDescription,
    guide: {
      ...generatedExecuteProjection.capability.contract.guide,
      example: { code: "return 1 + 1" },
      job: "Chain several calls in one program",
    },
  },
};

export const executeProjection = {
  ...generatedExecuteProjection,
  capability: execute,
};

export const capabilities = [
  ...contentCapabilities,
  execute,
  joinInterest,
  ...agentFeedbackCapabilities,
  ...suggestionCapabilities,
  ...swagWriteCapabilities,
] as const;

export const feedbackExecuteProjection = toExecuteCapability(
  [...contentCapabilities, ...feedbackCapabilities] as const,
  { declarations: "signatures" }
);

export const authenticatedCapabilities = [
  ...contentCapabilities,
  ...feedbackCapabilities,
  feedbackExecuteProjection.capability,
  joinInterest,
  ...agentFeedbackCapabilities,
  ...suggestionCapabilities,
  ...swagWriteCapabilities,
] as const;
