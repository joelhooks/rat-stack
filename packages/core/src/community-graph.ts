import { Schema } from "effect";

import { IsoDate } from "./cafe.js";

const url = Schema.String.check(
  Schema.isPattern(/^https:\/\/[^/\s]+(?:\/\S*)?$/u)
);

const id = Schema.NonEmptyString;

export const CommunityNode = Schema.Struct({
  id,
  kind: Schema.Literals([
    "profile",
    "repo",
    "project",
    "topic",
    "package",
    "video",
    "news",
    "page",
  ]),
  label: Schema.NonEmptyString,
  url,
  repo: Schema.optionalKey(Schema.String),
  peer: Schema.optionalKey(
    Schema.Struct({
      tier: Schema.String,
      reason: Schema.String,
      checked: IsoDate,
      url,
    })
  ),
});

export type NodeValue = typeof CommunityNode.Type;

export const CommunityEvidence = Schema.Struct({
  url,
  label: Schema.NonEmptyString,
  basis: Schema.NonEmptyString,
  checked: Schema.optionalKey(IsoDate),
});

export const Relation = Schema.Literals([
  "repository",
  "package",
  "topic",
  "directory",
  "news",
  "entry-news",
  "video",
  "published",
  "garden",
  "lore",
  "concept",
]);

export const CommunityEdge = Schema.Struct({
  from: id,
  to: id,
  kind: Relation,
  evidence: Schema.NonEmptyArray(CommunityEvidence),
});

export type EdgeValue = typeof CommunityEdge.Type;

export const CommunityGraph = Schema.Struct({
  nodes: Schema.Record(Schema.String, CommunityNode),
  edges: Schema.Array(CommunityEdge),
});

export const CommunityAdjacency = Schema.Record(
  Schema.String,
  Schema.Array(Schema.Int)
);

export const CommunityIndex = Schema.Struct({
  ...CommunityGraph.fields,
  adjacency: CommunityAdjacency,
});

export type IndexValue = typeof CommunityIndex.Type;

export const CommunityQuery = Schema.Struct({
  nodeId: id.check(Schema.isMaxLength(2048)),
  relation: Schema.optionalKey(Relation),
  offset: Schema.optionalKey(
    Schema.Int.check(
      Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
    )
  ),
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))
  ),
});

export const CommunityNeighborhood = Schema.Struct({
  node: CommunityNode,
  neighbors: Schema.Array(
    Schema.Struct({ node: CommunityNode, edge: CommunityEdge })
  ),
  total: Schema.Int,
  nextOffset: Schema.NullOr(Schema.Int),
});

export const adjacent = (graph: IndexValue, nodeId: string) =>
  (Object.hasOwn(graph.adjacency, nodeId)
    ? (graph.adjacency[nodeId] ?? [])
    : []
  ).flatMap((index) => {
    const edge = graph.edges[index];

    if (edge === undefined) {
      return [];
    }

    const node = graph.nodes[edge.from === nodeId ? edge.to : edge.from];

    return node === undefined ? [] : [{ node, edge }];
  });

export const neighborhood = (
  graph: IndexValue,
  { nodeId, relation, offset = 0, limit = 20 }: typeof CommunityQuery.Type
): typeof CommunityNeighborhood.Type | undefined => {
  const node = graph.nodes[nodeId];

  if (!Object.hasOwn(graph.nodes, nodeId) || node === undefined) {
    return undefined;
  }

  const rows = adjacent(graph, nodeId).filter(
    ({ edge }) => relation === undefined || relation === edge.kind
  );

  const end = offset + limit;

  return {
    node,
    neighbors: rows.slice(offset, end),
    total: rows.length,
    nextOffset: end < rows.length ? end : null,
  };
};
