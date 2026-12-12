import * as Contracts from "@rat-stack/core/contracts";
import { Schema } from "effect";

export {
  BacklinksOutput as LoreBacklinksSchema,
  LoreEdge as LoreEdgeSchema,
  LoreEdgeKind as LoreEdgeKindSchema,
  LoreGroup as LoreGroupSchema,
  LoreNode as LoreNodeSchema,
  LorePageReference as LorePageReferenceSchema,
  LorePathOutput as LorePathSchema,
  MentionsOutput as LoreMentionsSchema,
  NeighborsOutput as LoreNeighborsSchema,
} from "@rat-stack/core/contracts";

export const LoreGraphSnapshotSchema = Schema.Struct({
  edges: Schema.Array(Contracts.LoreEdge),
  nodes: Schema.Array(Contracts.LoreNode),
});

export type LoreGroup = typeof Contracts.LoreGroup.Type;

export type LorePageReference = typeof Contracts.LorePageReference.Type;

export type LoreNode = typeof Contracts.LoreNode.Type;

export type LoreEdgeKind = typeof Contracts.LoreEdgeKind.Type;

export type LoreEdge = typeof Contracts.LoreEdge.Type;

export type LoreGraphSnapshot = typeof LoreGraphSnapshotSchema.Type;

export type LoreBacklinks = typeof Contracts.BacklinksOutput.Type;

export type LoreNeighbors = typeof Contracts.NeighborsOutput.Type;

export type LoreMentions = typeof Contracts.MentionsOutput.Type;

export type LorePath = typeof Contracts.LorePathOutput.Type;

export { buildLoreGraph } from "./build-graph.ts";

export type {
  BuildLoreGraphInput,
  LoreBuildLink,
  LoreBuildPage,
} from "./build-graph.ts";
