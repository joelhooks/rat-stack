import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path, Schema } from "effect";
import { HttpRouter } from "effect/http";
import { DomUtils, parseDocument } from "htmlparser2";

import { TubeData } from "../../web/src/client/tube/data.ts";
import { ContentAssetManifest, emitAssets } from "../scripts/emit-assets.ts";
import { buildWorkshop } from "../scripts/tokenmaxx-workshop.ts";
import { mischiefRoutes } from "../src/app.js";
import { contentResources, ogImagePath } from "./content-fixture.js";
import {
  allStarsAvatarPaths,
  allStarsRoutes,
  cartridgesImageJpegBase64,
  dillonPosterJpegBase64,
  faviconIcoBase64,
  fixtureBytes,
  appleTouchIconPngBase64,
  ratSvg,
  ogImages,
  originToken,
  tokenmaxxImageJpegBase64,
} from "./generated-content.js";
import { TestSandbox } from "./test-sandbox.js";

const diagrams: readonly (readonly [route: string, name: string])[] = [
  ["/lore/alchemy-domain", "alchemy-domain.svg"],
  ["/systems/catalog", "catalog-events.svg"],
  ["/systems/interest", "interest-outbox.svg"],
  ["/systems/analytics", "analytics-three-destinations.svg"],
  ["/systems/turbo-cache", "turbo-cache-trust.svg"],
  ["/systems/swag", "swag-storage.svg"],
  ["/systems/auth", "feedback-approval.svg"],
  [
    "/lore/queues-pipelines-workflows-and-k2-do-different-jobs",
    "durability-primitives.svg",
  ],
  [
    "/lore/workers-answer-requests-durable-objects-own-named-state",
    "named-storage.webp",
  ],
  ["/lore/backpressure-reaches-the-producer", "queue-pressure.webp"],
  ["/lore/a-browser-send-follows-one-path", "browser-send-path.svg"],
  ["/lore/lifecycles-are-machines", "lifecycles-are-machines.svg"],
  ["/lore/trace-meaningful-operations", "trace-parent-or-link.svg"],
  ["/lore/layers-make-dependencies-explicit", "layers-dependencies.webp"],
  ["/lore/ui-behaviour-is-a-scene", "ui-behaviour-scene.webp"],
  ["/lore/context-and-requirements", "what-it-still-needs.webp"],
  ["/lore/effect-basics", "effect-is-a-recipe.webp"],
  ["/skills/durability", "what-survives-a-crash.webp"],
  ["/skills/learn-alchemy", "plan-then-deploy.webp"],
  ["/skills/model-a-protocol", "two-saves-one-crash.webp"],
  ["/skills/model-a-protocol", "every-order.webp"],
];

const diagramPath = (name: string, theme: "light" | "dark") =>
  `/diagrams/${name.replace(".", `-${theme}.`)}`;

const expectDiagram = (
  route: string,
  diagram: string,
  html: string,
  body: string
) => {
  const image = DomUtils.getElementsByTagName(
    "img",
    parseDocument(html).children
  ).find((element) => element.attribs.src === diagramPath(diagram, "light"));

  expect(image?.attribs.alt?.trim(), route).toBeTruthy();
  const picture = image?.parent?.children ?? [];

  const source = DomUtils.getElementsByTagName("source", picture).find(
    (element) => element.attribs.media === "(prefers-color-scheme: dark)"
  );

  expect(source?.attribs.srcset, route).toBe(diagramPath(diagram, "dark"));

  const caption = DomUtils.getElementsByTagName(
    "figcaption",
    image?.parent?.parent?.children ?? []
  )
    .map((element) => DomUtils.textContent(element))
    .join("")
    .trim();

  expect(caption, route).not.toBe("");
  expect(body, route).toContain(caption);
  expect(body, route).not.toMatch(
    /<\/?(?:picture|source|img|figure|figcaption)\b/iu
  );
};

const manifestAt = Effect.fnUntraced(function* manifestAt(directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(`${directory}/manifest.json`);

  return yield* Schema.decodeEffect(
    Schema.fromJsonString(ContentAssetManifest)
  )(text);
});

it.effect(
  "emits every page and image, deploys no page HTML, and serves the Markdown and image bytes unchanged",
  () =>
    Effect.gen(function* emittedContentParity() {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = path.resolve(import.meta.dirname, "../dist/content");
      const manifest = yield* manifestAt(directory);

      const tube = yield* fs
        .readFileString(
          new URL("../../../.brain/data/tube.json", import.meta.url).pathname
        )
        .pipe(
          Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(TubeData)))
        );

      const workshop = yield* buildWorkshop(
        path.resolve(import.meta.dirname, "../../..")
      );

      expect(manifest.pages.map((page) => page.route).toSorted()).toEqual(
        [
          "/",
          "/lore",
          "/prompts",
          "/news",
          "/news/latest",
          "/directory",
          "/tube",
          ...tube.videos.flatMap((video) =>
            video.page === undefined ? [] : [`/tube/${video.slug}`]
          ),
          "/search",
          "/cartridges",
          "/systems",
          "/skills",
          "/glossary",
          ...allStarsRoutes,
          ...workshop.pages.map((page) => page.routePath),
          ...contentResources.map((page) => page.routePath),
        ].toSorted()
      );
      expect(manifest.pages.every((page) => !page.route.endsWith(".svx"))).toBe(
        true
      );
      expect(manifest.pages.some((page) => page.route === "/tokenmaxx")).toBe(
        false
      );

      const deployedRoot = `${directory}/assets/${manifest.generation}`;

      const auditDirectory = path.resolve(
        import.meta.dirname,
        "../../../skills/security-audit"
      );

      const auditFiles = [
        "LICENSE",
        "RAT-STACK.md",
        "SKILL.md",
        "UPSTREAM.md",
        "report-schema.json",
      ];

      expect(
        manifest.images
          .filter((entry) => entry.startsWith("/skills/security-audit/"))
          .toSorted()
      ).toEqual(auditFiles.map((name) => `/skills/security-audit/${name}`));

      for (const name of auditFiles) {
        const source = yield* fs.readFile(path.join(auditDirectory, name));

        const published = yield* fs.readFile(
          `${deployedRoot}/skills/security-audit/${name}`
        );

        expect(published, name).toEqual(source);
      }

      const deployed = yield* fs.readDirectory(deployedRoot, {
        recursive: true,
      });

      expect(deployed.filter((file) => file.endsWith(".html"))).toEqual([]);
      expect(
        deployed
          .filter((file) => file.startsWith("skills/security-audit/"))
          .toSorted()
      ).toEqual(auditFiles.map((name) => `skills/security-audit/${name}`));

      for (const file of deployed.filter(
        (entry) => entry.endsWith(".json") || entry.endsWith(".md")
      )) {
        const text = yield* fs.readFileString(`${deployedRoot}/${file}`);

        expect(text.toLowerCase().includes("<!doctype html"), file).toBe(false);
      }

      yield* Effect.acquireUseRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(
            mischiefRoutes().pipe(Layer.provide(TestSandbox)),
            { disableLogger: true }
          )
        ),
        ({ handler }) =>
          Effect.gen(function* compareServedAssets() {
            const svxLink = /(?:href="|\]\()\/[^"\s)]*\.svx(?:[?#"\s)]|$)/u;

            for (const page of manifest.pages) {
              const html = yield* fs.readFileString(
                `${directory}/documents/${manifest.generation}${page.document}`
              );

              const expected = yield* fs.readFileString(
                `${directory}/assets/${manifest.generation}${page.markdown}`
              );

              const response = yield* Effect.promise(
                handler.bind(
                  undefined,
                  new Request(`https://ratstack.sh${page.route}`, {
                    headers: { accept: "text/markdown" },
                  }),
                  undefined
                )
              );

              const body = yield* Effect.promise(response.text.bind(response));

              const imageUrl =
                /property="og:image" content="(?<url>[^"]+)"/u.exec(html)
                  ?.groups?.url;

              expect(imageUrl, page.route).toBeDefined();

              const imagePath = new URL(
                (imageUrl ?? "").replaceAll(originToken, "https://ratstack.sh")
              ).pathname;

              expect(manifest.images, page.route).toContain(imagePath);

              for (const [route, diagram] of diagrams) {
                if (route === page.route) {
                  expectDiagram(route, diagram, html, body);
                }
              }

              expect(html).not.toMatch(svxLink);
              expect(body).not.toMatch(svxLink);
              expect(response.status).toBe(200);
              expect(body).toBe(
                expected.replaceAll(originToken, "https://ratstack.sh")
              );
            }

            for (const page of manifest.pages.filter((entry) =>
              entry.route.startsWith("/resources/")
            )) {
              for (const method of ["GET", "HEAD"]) {
                const response = yield* Effect.promise(
                  handler.bind(
                    undefined,
                    new Request(
                      `https://ratstack.sh${page.route}.svx?view=agent`,
                      { method }
                    ),
                    undefined
                  )
                );

                expect(response.status).toBe(301);
                expect(response.headers.get("location")).toBe(
                  `${page.route}?view=agent`
                );
              }
            }

            const missing = yield* Effect.promise(
              handler.bind(
                undefined,
                new Request("https://ratstack.sh/resources/missing.svx"),
                undefined
              )
            );

            expect(missing.status).toBe(404);

            for (const image of manifest.images) {
              const expected = yield* fs.readFile(
                `${directory}/assets/${manifest.generation}${image}`
              );

              const response = yield* Effect.promise(
                handler.bind(
                  undefined,
                  new Request(`https://ratstack.sh${image}`),
                  undefined
                )
              );

              expect(response.status).toBe(200);

              if (image.startsWith("/diagrams/")) {
                const svg = image.endsWith(".svg");
                expect(response.headers.get("content-type"), image).toBe(
                  svg ? "image/svg+xml; charset=utf-8" : "image/webp"
                );

                if (svg) {
                  const source = Buffer.from(expected).toString("utf-8");
                  expect(source, image).toMatch(
                    /<title\b[^>]*>[^<]+<\/title>/u
                  );
                  expect(source, image).toMatch(/<desc\b[^>]*>[^<]+<\/desc>/u);
                  expect(
                    source.replace(
                      /xmlns="http:(?:\/\/|&#47;&#47;)www\.w3\.org\/2000\/svg"/u,
                      ""
                    ),
                    image
                  ).not.toMatch(
                    /@import|https?:|(?:href\s*=|url\()\s*["']?(?!["']?#)/iu
                  );
                }
              }

              if (image === "/tube/gaps.json") {
                expect(response.headers.get("content-type")).toContain(
                  "application/json"
                );
              }

              const bytes = yield* Effect.promise(
                response.arrayBuffer.bind(response)
              );

              expect(bytes.byteLength).toBe(expected.byteLength);
              expect(
                Buffer.from(bytes).equals(Buffer.from(expected)),
                image
              ).toBe(true);
            }
          }),
        ({ dispose }) => Effect.promise(dispose)
      );

      const images = [
        { base64: faviconIcoBase64, path: "/favicon.ico" },
        { base64: appleTouchIconPngBase64, path: "/apple-touch-icon.png" },
        {
          base64: Buffer.from(ratSvg).toString("base64"),
          path: "/favicon.svg",
        },
        ...ogImages.map((image) => ({
          base64: image.pngBase64,
          path: ogImagePath(image.routePath),
        })),
        {
          base64: tokenmaxxImageJpegBase64,
          path: "/tokenmaxx/four-comma-club.jpg",
        },
        {
          base64: fixtureBytes("/tokenmaxx/shitrat.jpg").toString("base64"),
          path: "/tokenmaxx/shitrat.jpg",
        },
        {
          base64: cartridgesImageJpegBase64,
          path: "/lore/cartridges/snes-sfam-cartridges.jpg",
        },
        ...[
          "cartridges-hardware-light.webp",
          "cartridges-hardware-dark.webp",
        ].map((fileName) => {
          const imagePath = `/lore/cartridges/${fileName}`;

          return {
            base64: fixtureBytes(imagePath).toString("base64"),
            path: imagePath,
          };
        }),
        ...[
          "one-typed-program-light.webp",
          "one-typed-program-dark.webp",
          "removable-cartridges-light.webp",
          "removable-cartridges-dark.webp",
          "the-fence-light.webp",
          "the-fence-dark.webp",
        ].map((fileName) => {
          const imagePath = `/home/${fileName}`;

          return {
            base64: fixtureBytes(imagePath).toString("base64"),
            path: imagePath,
          };
        }),
        ...diagrams.flatMap(([, name]) =>
          [diagramPath(name, "light"), diagramPath(name, "dark")].map(
            (imagePath) => ({
              base64: fixtureBytes(imagePath).toString("base64"),
              path: imagePath,
            })
          )
        ),
        ...["landscape", "portrait"].map((orientation) => {
          const imagePath = `/lore/infrastructure-as-effects/${orientation}.svg`;

          return {
            base64: fixtureBytes(imagePath).toString("base64"),
            path: imagePath,
          };
        }),
        {
          base64: dillonPosterJpegBase64,
          path: "/lore/dependency-injection-is-the-reason-to-choose-effect/dillon-mulroy-di.jpg",
        },
      ];

      expect(manifest.images.toSorted()).toEqual(
        [
          ...images.map((image) => image.path),
          ...[
            "init-runs-twice",
            "cache-completed-values",
            "flags",
            "publish-the-cut-before-trimming",
            "request-lifetime-is-not-durability",
          ].flatMap((slug) => [
            `/diagrams/${slug}-light.svg`,
            `/diagrams/${slug}-dark.svg`,
          ]),
          ...allStarsAvatarPaths,
          ...auditFiles.map((name) => `/skills/security-audit/${name}`),
          "/tokenmaxx/setup.md",
          "/graph.md",
          "/tube/gaps.json",
          "/vectors/authority-boundary.v1.json",
          "/vectors/verdict-lattice.v1.json",
          "/spec/telemetry.json",
        ].toSorted()
      );
    }).pipe(Effect.provide(NodeServices.layer))
);

it.effect(
  "publishes only current routes and prunes the previous generation",
  () =>
    Effect.gen(function* replaceAssetSet() {
      const fs = yield* FileSystem.FileSystem;
      const temporary = yield* fs.makeTempDirectoryScoped();
      const directory = `${temporary}/content`;
      yield* emitAssets({
        directory,
        images: [],
        pages: [{ documentHtml: "old", routePath: "/old", text: "old" }],
      });
      const previous = yield* manifestAt(directory);
      yield* emitAssets({
        directory,
        images: [],
        pages: [{ documentHtml: "new", routePath: "/new", text: "new" }],
      });
      const current = yield* manifestAt(directory);
      expect(current.generation).not.toBe(previous.generation);
      expect(current.pages.some((page) => page.route === "/old")).toBe(false);
      expect(
        yield* fs.readFileString(
          `${directory}/assets/${current.generation}/new.md`
        )
      ).toBe("new");
      expect(
        yield* fs.exists(`${directory}/assets/${previous.generation}/old.md`)
      ).toBe(false);
      expect(
        yield* fs.exists(`${directory}/documents/${previous.generation}`)
      ).toBe(false);
      expect(current).toEqual({
        generation: current.generation,
        images: [],
        pages: [{ document: "/new.html", markdown: "/new.md", route: "/new" }],
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
);
