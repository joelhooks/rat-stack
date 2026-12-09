import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Sandbox } from "@rat-stack/capability/sandbox";
import { Effect, FileSystem, Layer, Predicate, Schema } from "effect";
import { HttpRouter } from "effect/http";
import { DomUtils, parseDocument } from "htmlparser2";

import { nodeAssetsLayer } from "../../site/src/node-content.js";
import { StaticAssets } from "../../site/src/static-assets.js";

type SiteRoutes = () => Layer.Layer<
  never,
  never,
  HttpRouter.HttpRouter | Sandbox | StaticAssets
>;

const SiteEntry = Schema.Struct({
  mischiefRoutes: Schema.declare<SiteRoutes>((value): value is SiteRoutes =>
    Predicate.isFunction(value)
  ),
});

const builtSite = () =>
  import(new URL("../../site/dist/app.js", import.meta.url).href).then(
    Schema.decodeUnknownSync(SiteEntry)
  );

const noSandbox = Layer.succeed(Sandbox, {
  run: Effect.fn("Sandbox.run")(() =>
    Effect.die(new Error("A public Markdown read must not use the sandbox"))
  ),
});

const route = "/lore/services-capture-dependencies";

const origin = "https://ratstack.sh";

const page = Effect.gen(function* readPrerenderedLore() {
  const fs = yield* FileSystem.FileSystem;

  const html = yield* fs.readFileString(
    `${import.meta.dirname}/../dist/client${route}/index.html`
  );

  return parseDocument(html);
});

it.layer(NodeServices.layer)((test) => {
  test.effect(
    "prerendered lore puts both pinned excerpts in snippet figures",
    () =>
      Effect.gen(function* snippetFigures() {
        const document = yield* page;

        const figures = DomUtils.getElementsByTagName(
          "figure",
          document
        ).filter((figure) => figure.attribs.class === "code-snippet");

        expect(figures.map((figure) => DomUtils.textContent(figure))).toEqual([
          expect.stringContaining("export class FileInspector"),
          expect.stringContaining('Effect.fn("FileInspector.inspect")'),
        ]);
      })
  );

  test.effect("prerendered lore links its seven bibliography sources", () =>
    Effect.gen(function* bibliographyLinks() {
      const document = yield* page;

      const bibliography = DomUtils.getElementsByTagName(
        "section",
        document
      ).find((section) => section.attribs["aria-labelledby"] === "sources");

      const links = DomUtils.getElementsByTagName("a", bibliography ?? []);

      expect(links).toHaveLength(7);
      expect(links.map((link) => link.attribs.href)).toContain(
        "https://github.com/kitlangton/effect-solutions/issues/24"
      );
    })
  );

  test.effect(
    "prerendered lore links the expected failure to its article",
    () =>
      Effect.gen(function* articleCrossLink() {
        const document = yield* page;

        const link = DomUtils.getElementsByTagName("a", document).find(
          (anchor) => DomUtils.textContent(anchor) === "expected failure"
        );

        expect(link?.attribs.href).toBe("/lore/error-model");
      })
  );

  test.effect("the public lore route serves the generated agent Markdown", () =>
    Effect.gen(function* publicAgentMarkdown() {
      const assets = yield* StaticAssets.pipe(Effect.provide(nodeAssetsLayer));
      const bytes = yield* assets.read(`${route}.md`);

      const markdown = new TextDecoder()
        .decode(bytes)
        .replaceAll("__RATSTACK_ORIGIN__", origin);

      const { mischiefRoutes } = yield* Effect.promise(builtSite);

      yield* Effect.acquireUseRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(
            mischiefRoutes().pipe(
              Layer.provide([Layer.succeed(StaticAssets, assets), noSandbox])
            ),
            { disableLogger: true }
          )
        ),
        ({ handler }) =>
          Effect.gen(function* requestAgentMarkdown() {
            for (const headers of [{}, { accept: "text/markdown" }]) {
              const response = yield* Effect.promise(() =>
                handler(new Request(`${origin}${route}`, { headers }))
              );

              const body = yield* Effect.promise(() => response.text());

              expect(response.status).toBe(200);
              expect(response.headers.get("content-type")).toBe(
                "text/markdown; charset=utf-8"
              );
              expect(body).toBe(markdown);
              expect(body).toContain("## Sources");
              expect(body).toContain("[expected failure](/lore/error-model)");
            }
          }),
        ({ dispose }) => Effect.promise(dispose)
      );
    })
  );
});
