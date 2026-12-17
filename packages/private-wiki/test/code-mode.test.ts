import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import {
  AuthorizationDenied,
  Authorize,
  CurrentSurface,
} from "@rat-stack/capability/authorize";
import { layerSubprocess } from "@rat-stack/capability/sandbox-node";
import { Effect, Layer } from "effect";

import {
  PrivateWiki,
  privateWikiCodeMode,
  privateWikiExecuteCapability,
  wikiClaimsForConcept,
  wikiConceptGraph,
  wikiGetPage,
  wikiOverview,
  wikiSearch,
  wikiTaxonomy,
} from "../src/index.js";
import { siteSandbox } from "../src/off.js";
import { syntheticConfig, syntheticSources } from "./fixture.js";

const corpusLayer = PrivateWiki.fromSources(
  syntheticSources(),
  syntheticConfig
);

describe("private wiki capabilities and surface boundaries", () => {
  it.effect(
    "refuses public/external MCP and HTTP surfaces even when Authorize allows",
    () =>
      Effect.gen(function* verifySurfaceFence() {
        for (const forbiddenSurface of ["mcp", "http"] as const) {
          const error = yield* wikiOverview
            .handler({})
            .pipe(
              Effect.provideService(CurrentSurface, forbiddenSurface),
              Effect.flip
            );

          expect(error).toBeInstanceOf(AuthorizationDenied);
          expect(error).toMatchObject({ verdict: "forbidden" });
        }
      }).pipe(Effect.provide(Layer.mergeAll(corpusLayer, Authorize.allowAll)))
  );

  it.effect("fails closed when Authorize denies", () =>
    Effect.gen(function* verifyDenyAll() {
      const error = yield* wikiSearch
        .handler({ query: "plane" })
        .pipe(Effect.provideService(CurrentSurface, "cli"), Effect.flip);

      expect(error).toBeInstanceOf(AuthorizationDenied);
      expect(error).toMatchObject({ verdict: "forbidden" });
    }).pipe(Effect.provide(Layer.mergeAll(corpusLayer, Authorize.denyAll)))
  );

  it.effect(
    "serves bounded overview, search, page, taxonomy, graph, and concept claims on authorized private surfaces",
    () =>
      Effect.gen(function* verifyCapabilities() {
        const overview = yield* wikiOverview.handler({});
        expect(overview.title).toBe("Cedar Bench Field Notes");
        expect(overview.health.pages).toBe(7);
        expect(overview.topConcepts).toContain("hand-plane");

        const search = yield* wikiSearch.handler({
          limit: 5,
          query: "chip-out",
        });

        expect(search.pages.map((hit) => hit.entry.id)).toContain("tearout");

        const page = yield* wikiGetPage.handler({ id: "old-plane" });
        expect(page.canonicalId).toBe("hand-plane");
        expect(page.narrower.map((entry) => entry.id)).toContain(
          "bevel-up-plane"
        );

        const taxonomy = yield* wikiTaxonomy.handler({ rootId: "hand-plane" });
        expect(taxonomy.nodes.map((node) => node.id)).toEqual([
          "hand-plane",
          "bevel-up-plane",
        ]);

        const graph = yield* wikiConceptGraph.handler({
          conceptId: "hand-plane",
        });

        expect(graph.nodes.map((node) => node.id)).toContain("bevel-up-plane");
        expect(graph.edges.length).toBeGreaterThan(0);

        const claims = yield* wikiClaimsForConcept.handler({
          conceptId: "tearout",
        });

        expect(claims.total).toBe(2);
        expect(claims.claims.map((claim) => claim.id)).toContain("cl-ht-001");
      }).pipe(
        Effect.provideService(CurrentSurface, "cli"),
        Effect.provide(Layer.mergeAll(corpusLayer, Authorize.allowAll))
      )
  );
});

describe("privateWikiCodeMode projection", () => {
  it("refuses blank, anonymous, or public callers at construction", () => {
    for (const caller of ["", "   ", "anonymous", "public", "public-mcp"]) {
      expect(() =>
        privateWikiCodeMode({
          caller,
          deployment: "private-local",
        })
      ).toThrow(RangeError);
    }
  });

  it.effect(
    "executes a multi-step read-only query program through the subprocess code-mode sandbox",
    () => {
      const projection = privateWikiExecuteCapability({
        caller: "local-bench-agent",
        deployment: "private-local",
      });

      const code = [
        'const found = await tools.wiki.search({ query: "low-angle" });',
        "const conceptId = found.pages[0].entry.id;",
        "const graph = await tools.wiki.conceptGraph({ conceptId });",
        'const claims = await tools.wiki.claimsForConcept({ conceptId: "tearout" });',
        "return {",
        "  conceptId,",
        "  neighborIds: graph.nodes.map((node) => node.id),",
        "  claimCount: claims.total,",
        "};",
      ].join("\n");

      return Effect.gen(function* runCodeModeProgram() {
        const output = yield* projection.capability.handler({ code });

        expect(output.result).toMatchObject({
          claimCount: 2,
          conceptId: "bevel-up-plane",
        });
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            corpusLayer,
            Authorize.allowAll,
            layerSubprocess({ timeout: "5 seconds" }).pipe(
              Layer.provide(NodeServices.layer)
            )
          )
        )
      );
    }
  );

  it.effect(
    "fails with SandboxUnavailable when wired with the ./off sandbox seam",
    () => {
      const projection = privateWikiExecuteCapability({
        caller: "local-bench-agent",
        deployment: "private-local",
      });

      return Effect.gen(function* verifyDisabledSandbox() {
        const error = yield* projection.capability
          .handler({ code: "return await tools.wiki.overview({});" })
          .pipe(Effect.flip);

        expect(error).toMatchObject({
          kind: "HostFailure",
          tag: "SandboxUnavailable",
        });
      }).pipe(
        Effect.provide(
          Layer.mergeAll(corpusLayer, Authorize.allowAll, siteSandbox({}))
        )
      );
    }
  );
});
