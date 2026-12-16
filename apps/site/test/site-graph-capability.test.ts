import { expect, it } from "@effect/vitest";
import { SiteQuery, siteNeighborhood } from "@rat-stack/core/site-graph";
import type { SiteIndexValue } from "@rat-stack/core/site-graph";
import { Effect, Layer, Schema } from "effect";

import { siteNeighbors } from "../src/capabilities/site-graph.js";
import { ContentStore } from "../src/content-store.js";
import { nodeAssetsLayer } from "../src/node-content.js";
import { StaticAssets } from "../src/static-assets.js";

it.layer(ContentStore.layer.pipe(Layer.provide(nodeAssetsLayer)))((test) => {
  test.effect(
    "routes and canonical IDs return the same directed citations",
    () =>
      Effect.gen(function* resolveRoutes() {
        const nodeId = "/lore/init-runs-twice";
        const page = yield* siteNeighbors.handler({ nodeId });
        expect(page.node.id).toBe(`page:${nodeId}`);
        expect(
          yield* siteNeighbors.handler({
            nodeId: page.node.id,
            direction: "both",
          })
        ).toEqual(page);

        for (const direction of ["in", "out"] as const) {
          const links = yield* siteNeighbors.handler({
            nodeId,
            direction,
            relation: "link",
          });

          const expected = page.neighbors.filter(
            ({ edge }) =>
              edge.kind === "link" &&
              (direction === "in" ? edge.to : edge.from) === page.node.id
          );

          expect(expected.length).toBeGreaterThan(0);
          expect(links.neighbors).toEqual(expected);

          for (const row of links.neighbors) {
            expect(row.direction).toBe(direction);
            expect(row.edge.evidence[0].sourcePath).toBeTruthy();
          }
        }

        for (const id of [
          "profile:sam-goodwin",
          "repo:effect-ts/effect",
          "learn:lore.context-and-requirements",
        ]) {
          expect((yield* siteNeighbors.handler({ nodeId: id })).node.id).toBe(
            id
          );
        }
      })
  );

  test.effect(
    "offsets page the filtered edges and stop at the last match",
    () =>
      Effect.gen(function* paginateTerms() {
        const query = {
          nodeId: "glossary:effect",
          direction: "in",
          relation: "mentions-term",
        } as const;

        const first = yield* siteNeighbors.handler(query);
        expect(first.neighbors).toHaveLength(20);
        expect(first.nextOffset).toBe(20);
        const offset = yield* Effect.fromNullishOr(first.nextOffset);

        const second = yield* siteNeighbors.handler({
          ...query,
          offset,
          limit: 2,
        });

        const combined = yield* siteNeighbors.handler({ ...query, limit: 22 });
        expect(second.neighbors).toHaveLength(2);
        expect([...first.neighbors, ...second.neighbors]).toEqual(
          combined.neighbors
        );

        const last = yield* siteNeighbors.handler({
          ...query,
          offset: first.total - 1,
        });

        expect(last.neighbors).toHaveLength(1);
        expect(last.nextOffset).toBeNull();
        expect(Schema.is(SiteQuery)({ ...query, limit: 51 })).toBe(false);
      })
  );

  test.effect("an isolated node succeeds and an unknown node fails", () =>
    Effect.gen(function* distinguishAbsence() {
      const store = yield* ContentStore;
      const index = yield* store.readSiteIndex;

      const nodeId = yield* Effect.fromNullishOr(
        Object.keys(index.nodes).find(
          (key) => index.adjacency[key]?.length === 0
        )
      );

      expect(yield* siteNeighbors.handler({ nodeId })).toMatchObject({
        node: { id: nodeId },
        neighbors: [],
        total: 0,
        nextOffset: null,
      });

      const failure = yield* Effect.flip(
        siteNeighbors.handler({ nodeId: "page:/absent-test" })
      );

      expect(failure._tag).toBe("ResourceNotFound");
      expect(failure).toMatchObject({ id: "page:/absent-test" });
    })
  );
});

it.effect("unavailable graph data is an asset failure", () =>
  Effect.gen(function* missingGraph() {
    const failure = yield* Effect.flip(
      siteNeighbors.handler({ nodeId: "/lore/init-runs-twice" })
    );

    expect(failure._tag).toBe("AssetReadError");
    expect(failure).toMatchObject({
      path: "/_content/site-graph.json",
    });
  }).pipe(
    Effect.provide(
      ContentStore.layer.pipe(
        Layer.provide(Layer.succeed(StaticAssets, StaticAssets.unavailable))
      )
    )
  )
);

it("includes self-edges in incoming and outgoing neighborhoods without duplicating both", () => {
  const selfNode = {
    aliases: ["/lore/self"],
    id: "page:/lore/self",
    kind: "lore" as const,
    label: "Self reference",
    routePath: "/lore/self",
    url: "https://ratstack.sh/lore/self",
  };

  const selfEdge = {
    evidence: [
      {
        basis: "transcludes",
        label: "Self transclusion",
        locator: "line:1",
        sourcePath: ".brain/resources/lore/self.mdfx",
        url: "https://ratstack.sh/lore/self#claim",
      },
    ] as const,
    from: selfNode.id,
    kind: "transcludes" as const,
    to: selfNode.id,
  };

  const index: SiteIndexValue = {
    adjacency: { [selfNode.id]: [0] },
    aliases: { "/lore/self": selfNode.id },
    edges: [selfEdge],
    nodes: { [selfNode.id]: selfNode },
    version: 1,
  };

  const incoming = siteNeighborhood(index, {
    direction: "in",
    nodeId: "/lore/self",
    relation: "transcludes",
  });

  const outgoing = siteNeighborhood(index, {
    direction: "out",
    nodeId: "/lore/self",
    relation: "transcludes",
  });

  const both = siteNeighborhood(index, {
    direction: "both",
    nodeId: "/lore/self",
    relation: "transcludes",
  });

  expect(incoming?.neighbors).toEqual([
    { direction: "in", edge: selfEdge, node: selfNode },
  ]);
  expect(outgoing?.neighbors).toEqual([
    { direction: "out", edge: selfEdge, node: selfNode },
  ]);
  expect(both?.neighbors).toHaveLength(1);
});
