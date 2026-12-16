import { expect, it } from "@effect/vitest";
import { SiteQuery } from "@rat-stack/core/site-graph";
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
