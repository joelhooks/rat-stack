import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path } from "effect";

import {
  cliCartridges,
  hostCartridges,
  unmountedCartridges,
} from "../../../scripts/cartridge-seams.ts";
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

const installedCartridges = Effect.gen(function* loadInstalled() {
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dirname, "../../..");

  const systems = new Set(sitemapMarkdown().match(/\/systems\/[a-z0-9-]+/gu));

  return yield* loadCartridges(root, systems);
});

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
  for (const [base, slug, packageName] of [
    ["apps/sample", "sample", "@rat-stack/sample-server"],
    ["packages/sample", "sample", "@rat-stack/sample"],
  ] as const) {
    test.effect(
      `deleting ${base} drops its entry, aliases and edges on rebuild`,
      () =>
        Effect.gen(function* removeFixture() {
          const fs = yield* FileSystem.FileSystem;
          const root = yield* fs.makeTempDirectoryScoped();
          const directory = `${root}/${base}`;
          yield* fs.makeDirectory(directory, { recursive: true });
          yield* fs.writeFileString(`${root}/pnpm-lock.yaml`, "importers: {}");
          const sourcePath = `${base}/index.ts`;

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
                name: packageName,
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
          expect(cartridgeMarkdown(before)).toContain(`tree/main/${base})`);
          expect(fixtureGraph(before).aliases[`/cartridges#${slug}`]).toBe(
            `cartridge:${slug}`
          );
          expect(
            fixtureGraph(before).edges.some(
              (edge) => edge.to === `package:${packageName}`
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
            fixtureGraph(after).aliases[`/cartridges#${slug}`]
          ).toBeUndefined();
          expect(fixtureGraph(after).edges).toEqual([]);
        })
    );
  }

  test.effect(
    "an infra-mounted cartridge earns its badge from a suite that removes its list",
    () =>
      Effect.gen(function* earnBadge() {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped();
        const suite = "apps/infra/test/stack-removal.test.ts";
        const sourcePath = "packages/sample/index.ts";
        yield* fs.makeDirectory(`${root}/packages/sample`, { recursive: true });
        yield* fs.makeDirectory(`${root}/apps/infra/test`, { recursive: true });
        yield* fs.writeFileString(`${root}/pnpm-lock.yaml`, "importers: {}");
        yield* fs.writeFileString(
          `${root}/${sourcePath}`,
          "export const Trace = 1;"
        );
        yield* fs.writeFileString(
          `${root}/packages/sample/package.json`,
          JSON.stringify({
            name: "@rat-stack/sample",
            ratStack: {
              cartridge: {
                job: "Trace calls.",
                pullOut: "Detach the layer.",
                resources: {
                  sourcePath,
                  summary: "Call log",
                  exportName: "Trace",
                },
              },
            },
          })
        );

        const seam = "apps/infra/src/sample.ts";
        const specifier = "@rat-stack/sample/worker";
        yield* fs.makeDirectory(`${root}/apps/infra/src`, { recursive: true });
        yield* fs.writeFileString(`${root}/${seam}`, "export {};");

        const load = loadCartridges(root, new Set(), [
          {
            list: "infraCartridges",
            listed: [{ name: "sample", seam, specifier }],
          },
        ]);

        yield* fs.writeFileString(
          `${root}/${suite}`,
          "for (const entry of otherCartridges) {}"
        );
        expect((yield* Effect.flip(load)).message).toContain(
          `${seam}: missing import for @rat-stack/sample`
        );

        yield* fs.writeFileString(
          `${root}/${seam}`,
          `export * from "${specifier}";`
        );
        expect(cartridgeMarkdown(yield* load)).toContain("Removal unverified");

        yield* fs.writeFileString(
          `${root}/${suite}`,
          "for (const entry of infraCartridges) {}"
        );
        expect((yield* Effect.flip(load)).message).toContain(
          "packages/sample/README.md: missing removal section"
        );

        yield* fs.writeFileString(
          `${root}/packages/sample/README.md`,
          "## Remove the cartridge\n\nDetach the layer.\n"
        );
        const [entry] = yield* load;
        expect(entry?.wire).toBe(seam);
        expect(entry?.proofs).toEqual([
          { label: "Automated removal", path: suite },
          {
            label: "Documented removal",
            path: "packages/sample/README.md#remove-the-cartridge",
          },
        ]);
      })
  );
});

const catalogLayer = Layer.mergeAll(
  NodeServices.layer,
  ContentStore.layer.pipe(Layer.provide(nodeAssetsLayer))
);

it.layer(catalogLayer)((test) => {
  test.effect(
    "the catalog and package are reachable from each cartridge fragment",
    () =>
      Effect.gen(function* traverse() {
        const installed = yield* installedCartridges;
        expect(installed.length).toBeGreaterThan(0);

        for (const cartridge of installed) {
          const nodeId = `cartridge:${cartridge.slug}`;

          const result = yield* siteNeighbors.handler({
            nodeId,
            direction: "both",
          });

          expect(
            yield* siteNeighbors.handler({
              nodeId: `/cartridges#${cartridge.slug}`,
            })
          ).toEqual(result);

          const expectedNeighbors = [
            "page:/cartridges",
            "page:/lore/cartridges",
            ...(cartridge.systems ?? []).map(
              (system) => `page:/systems/${system}`
            ),
            `package:${cartridge.name}`,
            "repo:joelhooks/rat-stack",
            ...(cartridge.pin?.repo === undefined
              ? []
              : [
                  `package:${cartridge.pin.name}`,
                  `repo:${cartridge.pin.repo}`,
                ]),
          ];

          expect(result.neighbors.map((row) => row.node.id)).toEqual(
            expect.arrayContaining(expectedNeighbors)
          );
        }
      })
  );

  test.effect(
    "shares the reader's evidence with agents, sitemaps and the social card",
    () =>
      Effect.gen(function* verifyCatalogSurfaces() {
        const installed = yield* installedCartridges;
        expect(installed.length).toBeGreaterThan(0);

        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const catalog = installed.filter(({ slug }) => slug === "catalog");

        const hasCatalog = yield* fs.exists(
          path.resolve(import.meta.dirname, "../../catalog/package.json")
        );

        expect(catalog).toHaveLength(hasCatalog ? 1 : 0);

        if (hasCatalog) {
          expect(catalog[0]).toMatchObject({
            name: "@rat-stack/catalog-server",
            sourcePath: "apps/catalog/package.json",
            wire: "apps/site/src/catalog.ts",
          });
        }

        const swag = installed.filter(({ slug }) => slug === "swag");

        const hasSwag = yield* fs.exists(
          path.resolve(import.meta.dirname, "../../swag/package.json")
        );

        expect(swag).toHaveLength(hasSwag ? 1 : 0);

        if (hasSwag) {
          expect(swag[0]).toMatchObject({
            name: "@rat-stack/swag-server",
            sourcePath: "apps/swag/package.json",
            wire: "apps/site/src/swag.ts",
          });
        }

        for (const { slug, proofs } of installed) {
          if (
            [...cliCartridges, ...hostCartridges, ...unmountedCartridges].some(
              ({ name }) => name === slug
            )
          ) {
            expect(
              proofs.map(({ label }) => label),
              slug
            ).toEqual(
              expect.arrayContaining([
                "Automated removal",
                "Documented removal",
              ])
            );
          }
        }

        const html = generatedReaderPage("/cartridges");
        const md = fixtureBytes("/cartridges.md").toString("utf-8");
        const fullText = llmsFullText(origin);

        for (const cartridge of installed) {
          const nodeId = `cartridge:${cartridge.slug}`;

          const hasAutomatedRemoval = cartridge.proofs.some(
            ({ label }) => label === "Automated removal"
          );

          const facts = [
            nodeId,
            `tree/main/${path.dirname(cartridge.sourcePath)}`,
            ...cartridge.proofs.map(({ label }) => label),
            ...(hasAutomatedRemoval ? [] : ["Removal unverified"]),
            ...(cartridge.pin ? [cartridge.pin.name] : []),
          ];

          for (const fact of facts) {
            expect(html, cartridge.slug).toContain(fact);
            expect(md, cartridge.slug).toContain(fact);
          }

          expect(html, cartridge.slug).toContain(`id="${cartridge.slug}"`);
          expect(md, cartridge.slug).toContain(
            `siteNeighbors({ nodeId: "${nodeId}", direction: "both" })`
          );
          expect(fullText, cartridge.slug).toContain(nodeId);
        }

        expect(html).not.toContain("siteNeighbors({");
        expect(llmsText(origin)).toContain("/cartridges.md");
        expect(sitemapXml(origin)).toContain(`${origin}/cartridges<`);
        expect(sitemapMarkdown()).toContain("/cartridges");
        expect(html).toContain("/og/cartridges.png?v=");
        expect(
          fixtureBytes("/og/cartridges.png").subarray(1, 4).toString()
        ).toBe("PNG");
      })
  );
});
