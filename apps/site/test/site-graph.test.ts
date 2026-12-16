import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { CommunityGraph } from "@rat-stack/core/community-graph";
import { CafeData } from "@rat-stack/core/contracts";
import {
  SiteGraph,
  SiteAdjacency,
  SiteNodeKind,
  resolveSiteNode,
  siteNeighborhood,
  pageConnections,
  adjacentSite,
} from "@rat-stack/core/site-graph";
import { Effect, FileSystem, Schema } from "effect";

import { TubeData } from "../../web/src/client/tube/data.ts";
import { PeerRows } from "../scripts/peers.ts";
import { graphBuilder } from "../scripts/site-graph-builder.ts";
import { collectDocument } from "../scripts/site-graph.ts";
import {
  dataFor,
  fixtureBytes,
  searchIndex,
  staticAssetPageRoutes,
} from "./generated-content.js";

const graph = {
  ...dataFor("/_content/site-graph.json", SiteGraph),
  adjacency: dataFor("/_content/site-adjacency.json", SiteAdjacency),
};

it("retains every public route, search result and community identity", () => {
  const nodes = Object.values(graph.nodes);
  expect(new Set(nodes.map((node) => node.kind))).toEqual(
    new Set(SiteNodeKind.literals)
  );
  const community = dataFor("/_content/community.json", CommunityGraph);

  for (const key of [
    ...staticAssetPageRoutes,
    ...Object.keys(community.nodes),
  ]) {
    expect(resolveSiteNode(graph, key), key).toBeDefined();
  }

  for (const item of searchIndex) {
    const node = resolveSiteNode(graph, item.id);

    const route =
      item.kind === "term" ? `/glossary#${item.name}` : item.routePath;

    expect(node?.routePath, item.id).toBe(route);
    expect(resolveSiteNode(graph, route)).toBe(node);
  }

  const aliases = nodes.flatMap((node) =>
    node.aliases.map((key) => [key, node.id])
  );

  expect(aliases).toHaveLength(Object.keys(graph.aliases).length);
  expect(Object.fromEntries(aliases)).toEqual(graph.aliases);
});

it("indexes each cited edge at both endpoints without adding reverse edges", () => {
  const keys = new Set<string>();
  const adjacency = new Map<string, number[]>();

  for (const id of Object.keys(graph.nodes)) {
    adjacency.set(id, []);
  }

  for (const [position, edge] of graph.edges.entries()) {
    keys.add(JSON.stringify([edge.from, edge.kind, edge.to]));

    for (const id of new Set([edge.from, edge.to])) {
      adjacency.get(id)?.push(position);
    }

    expect(
      new Set(edge.evidence.map((item) => JSON.stringify(item))).size
    ).toBe(edge.evidence.length);
  }

  expect(keys.size).toBe(graph.edges.length);
  expect(Object.fromEntries(adjacency)).toEqual(graph.adjacency);
  const markdown = fixtureBytes("/graph.md").toString("utf-8");
  expect(
    markdown.split("\n").filter((line) => line.startsWith("- "))
  ).toHaveLength(keys.size);
  expect(
    markdown.split("\n").filter((line) => line.startsWith("  - "))
  ).toHaveLength(graph.edges.flatMap((edge) => edge.evidence).length);
});

it.layer(NodeServices.layer)((test) => {
  test.effect(
    "every citation points to a checked-in file and the reader payload excludes the index",
    () =>
      Effect.gen(function* verifySources() {
        const fs = yield* FileSystem.FileSystem;

        const paths = new Set(
          graph.edges.flatMap((edge) =>
            edge.evidence.map((item) => item.sourcePath)
          )
        );

        for (const path of paths) {
          expect(
            yield* fs.exists(`${import.meta.dirname}/../../../${path}`),
            path
          ).toBe(true);
        }

        const reader = yield* fs.readFileString(
          `${import.meta.dirname}/../dist/reader-source.json`
        );

        expect(reader).not.toContain("mentions-term");

        const peers = yield* Schema.decodeEffect(
          Schema.fromJsonString(PeerRows)
        )(
          yield* fs.readFileString(
            `${import.meta.dirname}/../../../.brain/data/peers.json`
          )
        );

        for (const peer of peers) {
          expect(
            graph.nodes[`repo:${peer.repo.toLowerCase()}`]?.peer?.url
          ).toContain(peer.commit);
        }
      })
  );
  test.effect(
    "keeps each video and channel identity and never promotes recommendations to edges",
    () =>
      Effect.gen(function* verifyVideos() {
        const fs = yield* FileSystem.FileSystem;

        const { videos } = yield* Schema.decodeEffect(
          Schema.fromJsonString(TubeData)
        )(
          yield* fs.readFileString(
            `${import.meta.dirname}/../../../.brain/data/tube.json`
          )
        );

        for (const video of videos) {
          const id = `video:${video.url}`;
          expect(resolveSiteNode(graph, video.url)?.id).toBe(id);
          const publisher = resolveSiteNode(graph, video.channelUrl);
          const rows = adjacentSite(graph, id);
          expect(
            rows
              .filter((row) => row.edge.kind === "published")
              .map((row) => row.node.id)
          ).toEqual([publisher?.id]);
          expect(rows.some((row) => row.node.kind === "video")).toBe(false);
          expect(
            rows.some(
              (row) => row.edge.kind === "link" && row.direction === "out"
            )
          ).toBe(false);
        }
      })
  );
});

const sample = (id: string) => ({
  id,
  kind: "page" as const,
  url: `https://ratstack.sh/${id}`,
  label: "Same title",
});

const source = {
  label: "Guide",
  url: "https://ratstack.sh/a",
  sourcePath: "guide.md",
  locator: "L1",
  basis: "Explicit link",
};

it("resolves aliases before unioning evidence and pages directed neighbors", () => {
  const builder = graphBuilder();
  builder.add(sample("a"), ["/a"]);
  builder.add(sample("b"));
  builder.add(sample("isolated"));
  builder.connect("/a", "b", "link", source);
  builder.connect("a", "b", "link", source);
  builder.connect("/a", "b", "link", { ...source, locator: "L2" });
  builder.connect("b", "a", "citation", source);
  const index = builder.finish();
  const first = siteNeighborhood(index, { nodeId: "/a", limit: 1 });
  expect(first?.nextOffset).toBe(1);
  expect(first?.neighbors[0]?.edge.evidence).toHaveLength(2);
  expect(
    siteNeighborhood(index, { nodeId: "a", offset: 1 })?.neighbors[0]?.direction
  ).toBe("in");
  expect(
    siteNeighborhood(index, {
      nodeId: "a",
      direction: "out",
      relation: "citation",
    })?.total
  ).toBe(0);
  expect(pageConnections(index, "b").referencedBy[0]?.edge).toBe(
    first?.neighbors[0]?.edge
  );
  expect(siteNeighborhood(index, { nodeId: "isolated" })?.total).toBe(0);
  expect(siteNeighborhood(index, { nodeId: "constructor" })).toBeUndefined();
});

it("refuses conflicting aliases and dangling endpoints", () => {
  const builder = graphBuilder();
  builder.add(sample("a"), ["/same"]);
  expect(() => builder.add(sample("b"), ["/same"])).toThrow("Ambiguous alias");
  builder.connect("a", "missing", "link", source);
  expect(() => builder.finish()).toThrow("Unknown site graph endpoint");
});

it("discriminates authored links and quotations from code, ordinary prose and prerequisites", () => {
  const builder = graphBuilder();
  builder.add(sample("a"), ["/a"]);
  builder.add(sample("b"), ["/b"]);
  collectDocument(builder, new Map(), {
    sourcePath: "guide.md",
    routePath: "/a",
    rawText: [
      "[Read](/b#section)",
      "",
      '<Ref target="/b#conclusion" />',
      "",
      "Same title. `[sample](/missing)`",
    ].join("\n"),
  });
  const index = builder.finish();
  expect(index.edges.map((edge) => edge.kind)).toEqual(["link", "transcludes"]);
  expect(index.edges[1]?.evidence[0].locator).toContain("/b#conclusion");
  expect(
    siteNeighborhood(index, { nodeId: "b", direction: "out" })?.total
  ).toBe(0);
});

it("keeps repository ownership separate from a credited author", () => {
  const { news } = dataFor("/_content/cafe.json", CafeData);

  for (const row of news) {
    const credited = row.author.github !== null || row.author.x !== null;

    const incoming = adjacentSite(graph, `news:${row.url}`).filter(
      (item) => item.direction === "in"
    );

    expect(incoming.map((item) => item.edge.kind)).not.toContain(
      credited ? "repository-owner" : "authored"
    );
  }
});
