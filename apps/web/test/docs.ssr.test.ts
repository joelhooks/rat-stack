import { NodeServices } from "@effect/platform-node";
import { ssr } from "@effect/ui/html/testing";
import { TestHost } from "@effect/ui/testing";
import { expect, it } from "@effect/vitest";
import { Deferred, Effect, FileSystem, Path, Schema } from "effect";

import {
  docsCommands,
  ReadDoc,
  SearchDocs,
} from "../src/client/docs/command.js";
import { DocsPage } from "../src/client/docs/component.js";
import { Message } from "../src/client/docs/message.js";
import { initialModel } from "../src/client/docs/model.js";
import { changedUrl, docsResult } from "./docs-fixture.js";
import foldkitSearch from "./fixtures/foldkit-docs-parity.json";

const headSelector =
  'title, link[rel="canonical"], meta[name="description"], meta[property^="og:"], meta[name^="twitter:"], script[type="application/ld+json"]';

const builtPages = { "/search": foldkitSearch };

const ignoreImageCacheVersion = (tag: string) =>
  tag.replace(/(?<=\/og\/search\.png\?v=)[0-9a-f]{16}(?=")/u, "<version>");

it.live.prop(
  "every built docs page preserves Foldkit's text, links and head",
  { page: Schema.Literal("/search") },
  ({ page }) =>
    Effect.gen(function* docsParity() {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const html = yield* fs.readFileString(
        path.resolve(import.meta.dirname, "../dist/client/search/index.html")
      );

      const doc = new DOMParser().parseFromString(html, "text/html");

      const regions = [...doc.querySelectorAll("header, main, footer")];

      expect({
        head: [...doc.head.querySelectorAll(headSelector)].map((element) =>
          ignoreImageCacheVersion(element.outerHTML)
        ),
        links: regions.flatMap((region) =>
          [...region.querySelectorAll("a[href]")].map((link) => [
            link.textContent,
            link.getAttribute("href"),
          ])
        ),
        text: regions.map((region) =>
          (region.textContent ?? "").replaceAll(/\s+/gu, " ").trim()
        ),
      }).toEqual({
        ...builtPages[page],
        head: builtPages[page].head.map(ignoreImageCacheVersion),
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  { arbitrary: { runs: Object.keys(builtPages).length } }
);

it.effect(
  "the docs client adopts the idle server view without running RPC",
  () =>
    Effect.gen(function* docsAdoption() {
      const hydrated = yield* ssr(DocsPage, {});

      expect(hydrated.adopted).toEqual(["/DocsPage"]);
      expect(hydrated.model).toEqual(initialModel);
      expect(hydrated.commands).toEqual([]);
      expect(
        hydrated.container.querySelector("#docs-query")?.getAttribute("value")
      ).toBe("");
    }).pipe(Effect.provide([TestHost.layer(), docsCommands]))
);

it.effect(
  "editing preserves keyed result nodes; a differently ordered reply replaces them after loading",
  () =>
    Effect.gen(function* docsResultFocus() {
      const matches = [
        ...docsResult("first").matches,
        ...docsResult("second").matches,
      ];

      const nextReply = yield* Deferred.make<null>();

      const hydrated = yield* ssr(DocsPage, {}).pipe(
        Effect.provide([
          ReadDoc.toLayer(() =>
            Effect.die("This search must not read a document")
          ),
          SearchDocs.toLayer(({ generation, query }) =>
            (query === "first" ? Effect.void : Deferred.await(nextReply)).pipe(
              Effect.as(
                Message.SucceededSearch({
                  generation,
                  result: {
                    matches: query === "first" ? matches : matches.toReversed(),
                    total: matches.length,
                  },
                })
              )
            )
          ),
        ])
      );

      const { container, root } = hydrated;

      const visibleMatches = () =>
        [...container.querySelectorAll("li a")].map(
          (element) => element.textContent
        );

      root.send(changedUrl("/search?q=first"));
      yield* TestHost.settle;
      expect(visibleMatches()).toEqual(["first", "second"]);

      const rowLink = yield* Effect.fromNullishOr(
        container.querySelector<HTMLAnchorElement>('a[href="/lore/second"]')
      );

      root.send(Message.UpdatedQuery({ value: "second" }));
      yield* TestHost.settle;
      expect(container.querySelector('a[href="/lore/second"]')).toBe(rowLink);
      expect(visibleMatches()).toEqual(["first", "second"]);

      root.send(changedUrl("/search?q=second"));
      yield* TestHost.settle;
      expect(rowLink.isConnected).toBe(false);
      expect(visibleMatches()).toEqual([]);

      yield* Deferred.succeed(nextReply, null);
      yield* TestHost.settle;
      expect(visibleMatches()).toEqual(["second", "first"]);
    }).pipe(Effect.provide(TestHost.layer()))
);
