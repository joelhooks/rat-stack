import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Option, Path, Schema } from "effect";
import { ssr } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";

import { AllStarsPage } from "../src/client/all-stars-effect-ui/component.js";
import { hydrateAllStars } from "../src/client/all-stars-effect-ui/hydration.js";
import {
  AllStarsHandoff,
  AllStarsProps,
  allStarsHandoffId,
  allStarsRootId,
} from "../src/client/all-stars-effect-ui/model.js";
import { CafePage, ReaderSource } from "../src/reader-cafe.js";
import { renderAllStarsPage } from "../src/server/all-stars-effect-ui.js";
import {
  renderDocument,
  withReaderHead,
} from "../src/server/reader-document.js";
import { cafeParity, parseCafeHtml } from "./cafe-parity.js";
import fixture from "./fixtures/foldkit-all-stars-parity.json";

const cardSelector = "main ul > li:has(img)";

const assets = {
  entryScript: "/assets/all-stars-effect-ui-test.js",
  modulePreloads: [],
  stylesheets: [],
};

const allStarsFlags = Effect.gen(function* allStarsFlags() {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;

  const source = yield* fs.readFileString(
    paths.resolve(import.meta.dirname, "../dist/reader-pages.json")
  );

  const pages = yield* Schema.decodeEffect(
    Schema.fromJsonString(Schema.Array(ReaderSource))
  )(source);

  const flags = yield* Effect.fromOption(
    Option.fromNullishOr(pages.find((page) => page.page.path === "/community"))
  );

  const cafe = yield* Effect.fromOption(
    flags.cafe.pipe(Option.filter(CafePage.guards.AllStars))
  );

  return { cafe, flags };
});

it.live(
  "All Stars keeps the captured Foldkit text, links, avatars and landmarks",
  () =>
    Effect.gen(function* allStarsParity() {
      const { flags } = yield* allStarsFlags;

      const props = yield* Schema.decodeUnknownEffect(AllStarsProps)({
        people: fixture.people,
        community: { nodes: {}, edges: [], adjacency: {} },
      });

      const rendered = yield* renderAllStarsPage(
        { ...flags, references: Option.none() },
        props,
        assets
      );

      const html = renderDocument(withReaderHead(rendered, flags));

      const roster = parseCafeHtml(html);

      for (const control of roster.querySelectorAll(
        'main label:has(input[type="search"]), main [role=status]'
      )) {
        control.remove();
      }

      expect(yield* cafeParity(roster, cardSelector)).toEqual(fixture.legacy);
    }).pipe(Effect.provide(NodeServices.layer))
);

it.layer(TestHost.layer())("All Stars with committed data", (test) => {
  test.effect(
    "the built route preserves profile order and adopts its keyed cards",
    () =>
      Effect.gen(function* committedAllStars() {
        const { cafe } = yield* allStarsFlags;
        const fs = yield* FileSystem.FileSystem;
        const paths = yield* Path.Path;

        const output = parseCafeHtml(
          yield* fs.readFileString(
            paths.resolve(
              import.meta.dirname,
              "../dist/client/community/index.html"
            )
          )
        );

        const ordered = [
          ...cafe.people.filter(({ kind }) => kind === "person"),
          ...cafe.people.filter(({ kind }) => kind === "channel"),
        ];

        const expected = ordered.map(({ avatar, name, route }) => ({
          avatar,
          name,
          route,
        }));

        const cards = [...output.querySelectorAll(cardSelector)].map(
          (card) => ({
            avatar: card.querySelector("img")?.getAttribute("src"),
            name: card.querySelector("h3 a")?.textContent,
            route: card.querySelector("h3 a")?.getAttribute("href"),
          })
        );

        expect(cards).toEqual(expected);
        expect(cards.length).toBeGreaterThan(0);
        expect(
          output.querySelector('script[type="module"]')?.getAttribute("src")
        ).toMatch(/^\/assets\/all-stars-effect-ui-[\w-]+\.js$/u);
        expect(
          output.querySelector("[data-foldkit-app], [data-foldkit-flags]")
        ).toBeNull();
        expect(output.querySelector(`#${allStarsRootId}`)).not.toBeNull();

        const payload = output.querySelector(`#${allStarsHandoffId}`);
        expect(payload?.getAttribute("type")).toBe("application/json");

        const { props } = yield* Schema.decodeEffect(
          Schema.fromJsonString(AllStarsHandoff)
        )(payload?.textContent ?? "");

        expect(props).toEqual({
          people: cafe.people,
          community: cafe.community,
          glossary: cafe.glossary,
        });

        const sam = yield* Effect.fromNullishOr(
          output.querySelector('[id="profile:sam-goodwin"]')
        );

        expect(
          sam
            .querySelector('a[href="https://www.npmjs.com/package/alchemy"]')
            ?.getAttribute("rel")
        ).toBe("noopener noreferrer");
        expect(
          sam.querySelector('a[href="/community/sam-goodwin#relationships"]')
        ).not.toBeNull();
        expect(
          output.querySelector('li:has(img) a[href^="/tube/"]')
        ).not.toBeNull();
        expect(
          output.querySelector('li:has(img) a[href^="/lore/"]')
        ).not.toBeNull();

        const hydrated = yield* ssr(AllStarsPage, props);
        expect(hydrated.adopted).toEqual(["/AllStarsPage"]);
        expect(
          [...hydrated.container.querySelectorAll("li:has(img) h3 a")].map(
            (link) => link.getAttribute("href")
          )
        ).toEqual(ordered.map(({ route }) => route));
      }).pipe(Effect.provide(NodeServices.layer))
  );
});

it.layer(TestHost.layer())("community roster", (test) => {
  test.effect(
    "search filters the hydrated cards and clearing it restores the roster",
    () =>
      Effect.gen(function* search() {
        const { cafe } = yield* allStarsFlags;
        const fs = yield* FileSystem.FileSystem;
        const paths = yield* Path.Path;

        const page = parseCafeHtml(
          yield* fs.readFileString(
            paths.resolve(
              import.meta.dirname,
              "../dist/client/community/index.html"
            )
          )
        );

        const container = yield* Effect.fromNullishOr(
          page.querySelector<HTMLElement>(`#${allStarsRootId}`)
        );

        const payload = yield* Effect.fromNullishOr(
          page.querySelector(`#${allStarsHandoffId}`)
        );

        yield* Effect.acquireRelease(
          Effect.sync(() => {
            document.body.append(container, payload);
          }),
          () =>
            Effect.sync(() => {
              container.remove();
              payload.remove();
            })
        );
        yield* Effect.forkScoped(hydrateAllStars(document));
        yield* TestHost.settle;
        expect(container.dataset.hydrated).toBe("true");

        const input = yield* Effect.fromNullishOr(
          container.querySelector<HTMLInputElement>('input[type="search"]')
        );

        input.value = "sam-goodwin";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        yield* TestHost.settle;
        expect(
          [...container.querySelectorAll("h3 a")].map((link) =>
            link.getAttribute("href")
          )
        ).toEqual(["/community/sam-goodwin"]);
        expect(container.querySelector("[role=status]")?.textContent).toBe(
          "1 profile"
        );
        input.value = "";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        yield* TestHost.settle;
        expect(container.querySelectorAll("h3 a")).toHaveLength(
          cafe.people.length
        );

        const cloudflareCount = cafe.people.filter((person) =>
          [
            person.name,
            person.id,
            ...person.handles.map((handle) => handle.handle),
            ...person.topics,
            ...person.packages,
            ...person.repos.map((repo) => repo.repo),
          ].some((field) => field.toLowerCase().includes("cloudflare"))
        ).length;

        yield* Effect.acquireRelease(
          Effect.sync(() => {
            window.location.hash = "#topic%3Acloudflare";
            window.dispatchEvent(new HashChangeEvent("hashchange"));
          }),
          () =>
            Effect.sync(() => {
              window.location.hash = "";
            })
        );
        yield* TestHost.settle;
        expect(input.value).toBe("cloudflare");
        expect(container.querySelectorAll("h3 a")).toHaveLength(
          cloudflareCount
        );

        window.location.hash = "#profile%3Asam-goodwin";
        window.dispatchEvent(new HashChangeEvent("hashchange"));
        yield* TestHost.settle;
        expect(input.value).toBe("");
        expect(container.querySelectorAll("h3 a")).toHaveLength(
          cafe.people.length
        );
        expect(
          container.querySelector('[id="profile:sam-goodwin"]')
        ).not.toBeNull();
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
  );
});
