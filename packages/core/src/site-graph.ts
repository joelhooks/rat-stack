import { Schema } from "effect";

import {
  CommunityAdjacency,
  CommunityEvidence,
  CommunityNode,
  CommunityQuery,
} from "./community-graph.js";
import { LoreEdgeKind } from "./lore-edge-kind.js";

const id = Schema.NonEmptyString;

export const SiteNodeKind = Schema.Literals([
  "page",
  "cartridge",
  "lore",
  "resource",
  "system",
  "skill",
  "prompt",
  "principle",
  "learn",
  "glossary",
  "profile",
  "channel",
  "video",
  "repo",
  "package",
  "news",
  "project",
  "topic",
  "source",
]);

export const SiteNode = Schema.Struct({
  ...CommunityNode.fields,
  kind: SiteNodeKind,
  routePath: Schema.optionalKey(id),
  aliases: Schema.Array(id),
});

export type SiteNodeValue = typeof SiteNode.Type;

export const SiteEvidence = Schema.Struct({
  ...CommunityEvidence.fields,
  sourcePath: id,
  locator: id,
  excerpt: Schema.optionalKey(id),
});

export type SiteEvidenceValue = typeof SiteEvidence.Type;

export const SiteRelation = Schema.Literals([
  ...LoreEdgeKind.literals,
  "transcludes",
  "mentions-term",
  "prerequisite",
  "teaches-term",
  "repository",
  "package",
  "authored",
  "repository-owner",
  "published",
  "topic",
  "entry-news",
  "lists",
]);

export type SiteRelationValue = typeof SiteRelation.Type;

export const SiteEdge = Schema.Struct({
  from: id,
  to: id,
  kind: SiteRelation,
  evidence: Schema.NonEmptyArray(SiteEvidence),
});

export type SiteEdgeValue = typeof SiteEdge.Type;

export const SiteGraph = Schema.Struct({
  version: Schema.Literal(1),
  nodes: Schema.Record(Schema.String, SiteNode),
  aliases: Schema.Record(Schema.String, id),
  edges: Schema.Array(SiteEdge),
});

export type SiteGraphValue = typeof SiteGraph.Type;

export const SiteAdjacency = CommunityAdjacency;

export const SiteIndex = Schema.Struct({
  ...SiteGraph.fields,
  adjacency: SiteAdjacency,
});

export type SiteIndexValue = typeof SiteIndex.Type;

export const SiteQuery = Schema.Struct({
  ...CommunityQuery.fields,
  relation: Schema.optionalKey(SiteRelation),
  direction: Schema.optionalKey(Schema.Literals(["in", "out", "both"])),
});

export type SiteQueryValue = typeof SiteQuery.Type;

const neighbors = Schema.Array(
  Schema.Struct({
    node: SiteNode,
    edge: SiteEdge,
    direction: Schema.Literals(["in", "out"]),
  })
);

export const SiteNeighborhood = Schema.Struct({
  node: SiteNode,
  neighbors,
  total: Schema.Int,
  nextOffset: Schema.NullOr(Schema.Int),
});

export type SiteNeighborhoodValue = typeof SiteNeighborhood.Type;

export const PageConnections = Schema.Struct({
  connections: neighbors,
  referencedBy: neighbors,
  peopleAndProjects: neighbors,
  glossaryTerms: neighbors,
});

export type PageConnectionsValue = typeof PageConnections.Type;

export const resolveSiteNode = (graph: SiteGraphValue, key: string) => {
  const canonical = Object.hasOwn(graph.aliases, key)
    ? graph.aliases[key]
    : key;

  return canonical !== undefined && Object.hasOwn(graph.nodes, canonical)
    ? graph.nodes[canonical]
    : undefined;
};

export const adjacentSite = (
  index: SiteIndexValue,
  key: string
): SiteNeighborhoodValue["neighbors"] => {
  const current = resolveSiteNode(index, key);

  if (current === undefined) {
    return [];
  }

  return (index.adjacency[current.id] ?? []).flatMap((position) => {
    const edge = index.edges[position];

    if (edge === undefined) {
      return [];
    }

    const outgoing = edge.from === current.id;
    const node = index.nodes[outgoing ? edge.to : edge.from];

    return node === undefined
      ? []
      : [
          {
            node,
            edge,
            direction: outgoing ? ("out" as const) : ("in" as const),
          },
        ];
  });
};

export const siteNeighborhood = (
  index: SiteIndexValue,
  {
    nodeId,
    relation,
    direction = "both",
    offset = 0,
    limit = 20,
  }: SiteQueryValue
): SiteNeighborhoodValue | undefined => {
  const node = resolveSiteNode(index, nodeId);

  if (node === undefined) {
    return undefined;
  }

  const rows = adjacentSite(index, nodeId).flatMap((row) => {
    if (relation !== undefined && row.edge.kind !== relation) {
      return [];
    }

    if (direction === "both") {
      return [row];
    }

    if (direction === "out") {
      return row.edge.from === node.id
        ? [{ ...row, direction: "out" as const }]
        : [];
    }

    return row.edge.to === node.id
      ? [{ ...row, direction: "in" as const }]
      : [];
  });

  const end = offset + Math.min(limit, 50);

  return {
    node,
    neighbors: rows.slice(offset, end),
    total: rows.length,
    nextOffset: end < rows.length ? end : null,
  };
};

const peopleKinds = new Set([
  "profile",
  "channel",
  "project",
  "repo",
  "package",
]);

export const pageConnections = (
  index: SiteIndexValue,
  nodeId: string
): PageConnectionsValue => {
  const rows = adjacentSite(index, nodeId);

  const ordinary = rows.filter(
    ({ node }) => node.kind !== "glossary" && !peopleKinds.has(node.kind)
  );

  return {
    connections: ordinary.filter((row) => row.direction === "out"),
    referencedBy: ordinary.filter((row) => row.direction === "in"),
    peopleAndProjects: rows.filter(({ node }) => peopleKinds.has(node.kind)),
    glossaryTerms: rows.filter(({ node }) => node.kind === "glossary"),
  };
};
