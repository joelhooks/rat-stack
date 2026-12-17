import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";

import { cartridgeMarkdown, loadCartridges } from "../scripts/cartridges.ts";
import type { Cartridge } from "../scripts/cartridges.ts";
import { graphBuilder, origin } from "../scripts/site-graph-builder.ts";
import { collectCartridges } from "../scripts/site-graph-cartridges.ts";
import { siteNeighbors } from "../src/capabilities/site-graph.js";
import { ContentStore } from "../src/content-store.js";
import { nodeAssetsLayer } from "../src/node-content.js";
import {
  llmsFullText,
  llmsText,
  sitemapMarkdown,
  sitemapXml,
} from "./content-fixture.js";
import { fixtureBytes, generatedReaderPage } from "./generated-content.js";

const fixtureGraph = (entries: readonly Cartridge[]) => {
  const graph = graphBuilder();

  for (const routePath of ["/cartridges", "/lore/cartridges"]) {
    graph.add({
      id: `page:${routePath}`,
      kind: "page",
      routePath,
      label: routePath,
      url: origin + routePath,
    });
  }

  collectCartridges(graph, entries);

  return graph.finish();
};

it.layer(NodeServices.layer)((test) => {
  test.effect(
    "deleting a workspace drops its entry, aliases and edges on rebuild",
    () =>
      Effect.gen(function* removeFixture() {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped();
        const directory = `${root}/packages/sample`;
        yield* fs.makeDirectory(directory, { recursive: true });
        yield* fs.writeFileString(`${root}/pnpm-lock.yaml`, "importers: {}");
        const sourcePath = "packages/sample/index.ts";

        const data = {
          job: "Trace calls.",
          pullOut: "Detach the layer.",
          resources: { sourcePath, summary: "Call log", exportName: "Trace" },
        };

        const write = (
          cartridge: typeof data & { systems?: string[]; dependency?: string }
        ) =>
          fs.writeFileString(
            `${directory}/package.json`,
            JSON.stringify({
              name: "@rat-stack/sample",
              ratStack: { cartridge },
            })
          );

        yield* write(data);
        yield* fs.writeFileString(
          `${root}/${sourcePath}`,
          "export const Trace = 1;"
        );
        const load = loadCartridges(root, new Set());
        const before = yield* load;
        expect(cartridgeMarkdown(before)).toContain("Trace calls.");
        expect(fixtureGraph(before).aliases["/cartridges#sample"]).toBe(
          "cartridge:sample"
        );
        expect(
          fixtureGraph(before).edges.some(
            (edge) => edge.to === "package:@rat-stack/sample"
          )
        ).toBe(true);
        yield* write({ ...data, systems: ["missing"], dependency: "absent" });
        yield* fs.writeFileString(
          `${root}/${sourcePath}`,
          "export const Other = 1;"
        );
        const failure = yield* Effect.flip(load);
        expect(failure.message).toContain("/systems/missing");
        expect(failure.message).toContain("missing export Trace");
        expect(failure.message).toContain("pin for absent");
        yield* fs.remove(directory, { recursive: true });
        const after = yield* load;
        expect(cartridgeMarkdown(after)).not.toContain("Trace calls.");
        expect(
          fixtureGraph(after).aliases["/cartridges#sample"]
        ).toBeUndefined();
        expect(fixtureGraph(after).edges).toEqual([]);
      })
  );
});

it.layer(ContentStore.layer.pipe(Layer.provide(nodeAssetsLayer)))((test) => {
  test.effect(
    "the catalog and package are reachable from each cartridge fragment",
    () =>
      Effect.gen(function* traverse() {
        for (const [slug, system] of [
          ["events", "analytics"],
          ["code-mode", "code-mode"],
          ["turbo-cache", "turbo-cache"],
        ] as const) {
          const nodeId = `cartridge:${slug}`;

          const result = yield* siteNeighbors.handler({
            nodeId,
            direction: "both",
          });

          expect(
            yield* siteNeighbors.handler({ nodeId: `/cartridges#${slug}` })
          ).toEqual(result);
          expect(result.neighbors.map((row) => row.node.id)).toEqual(
            expect.arrayContaining([
              "page:/cartridges",
              "page:/lore/cartridges",
              `page:/systems/${system}`,
              `package:@rat-stack/${slug}`,
              "repo:joelhooks/rat-stack",
              ...(slug === "turbo-cache"
                ? [
                    "repo:joelhooks/alchemy-turbo-cache",
                    "package:alchemy-turbo-cache",
                  ]
                : []),
            ])
          );
        }
      })
  );
});

it("shares the reader's evidence with agents, sitemaps and the social card", () => {
  const html = generatedReaderPage("/cartridges");
  const md = fixtureBytes("/cartridges.md").toString("utf-8");

  for (const fact of [
    "cartridge:events",
    "Automated removal",
    "Documented removal",
    "Lint-enforced seam",
    "Vendor isolation",
    "Production exclusion",
    "Adoption tested",
    "Removal unverified",
    "better-auth",
    "alchemy-turbo-cache",
  ]) {
    expect(html).toContain(fact);
    expect(md).toContain(fact);
  }

  expect(html).toContain('id="code-mode"');
  expect(html).not.toContain("siteNeighbors({");
  expect(md).toContain(
    'siteNeighbors({ nodeId: "cartridge:events", direction: "both" })'
  );
  expect(llmsText(origin)).toContain("/cartridges.md");
  expect(llmsFullText(origin)).toContain("cartridge:code-mode");
  expect(sitemapXml(origin)).toContain(`${origin}/cartridges<`);
  expect(sitemapMarkdown()).toContain("/cartridges");
  expect(html).toContain("/og/cartridges.png?v=");
  expect(fixtureBytes("/og/cartridges.png").subarray(1, 4).toString()).toBe(
    "PNG"
  );
});
