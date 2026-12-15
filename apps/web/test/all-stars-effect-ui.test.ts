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
  Message,
  initial,
  transition,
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

      const rendered = yield* renderAllStarsPage(flags, props, assets);
      const html = renderDocument(withReaderHead(rendered, flags));

      const roster = parseCafeHtml(html);

      for (const control of roster.querySelectorAll(
        'main label:has(input[type="search"]), main .community-pivot, main [role=status]'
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
        });
        const start = initial(props);

        const selected = yield* Effect.fromNullishOr(
          props.community.nodes[start.selectedNodeId]
        );

        const neighbor = yield* Effect.fromNullishOr(start.selectedEvidenceId);

        const row = yield* Effect.fromNullishOr(
          props.community.edges.find(
            (edge) => edge.from === selected.id && edge.to === neighbor
          )
        );

        expect(
          output.querySelector("#community-selection a")?.getAttribute("href")
        ).toBe(selected.url);
        expect(
          output.querySelector("svg.community-rail")?.getAttribute("focusable")
        ).toBe("false");
        const panel = output.querySelector(".community-evidence");

        for (const source of row.evidence) {
          expect(panel?.textContent).toContain(source.url);

          if (source.checked !== undefined) {
            expect(panel?.textContent).toContain(source.checked);
          }
        }

        const searched = transition(
          props,
          start,
          Message.Search({ query: "Effect" })
        );

        const pivot = transition(
          props,
          searched,
          Message.Pivot({ id: neighbor })
        );

        expect(pivot.selectedNodeId).toBe(neighbor);
        expect(pivot.history).toEqual([selected.id]);
        expect(transition(props, pivot, Message.Back())).toEqual(searched);
        expect(transition(props, pivot, Message.Reset())).toEqual(start);
        expect(
          transition(
            props,
            start,
            Message.Restore({ id: neighbor, history: [selected.id] })
          )
        ).toEqual({ ...pivot, query: "" });
        const closed = transition(props, start, Message.Escape());
        expect(closed.selectedEvidenceId).toBeNull();
        expect(
          transition(props, closed, Message.Inspect({ id: neighbor }))
        ).toEqual(start);
        expect(
          transition(props, closed, Message.Escape()).expandedRelation
        ).toBeNull();

        const hydrated = yield* ssr(AllStarsPage, props);
        expect(hydrated.adopted).toEqual(["/AllStarsPage"]);

        const toggle = yield* Effect.fromNullishOr(
          hydrated.container.querySelector<HTMLButtonElement>(
            'button[aria-controls="community-branch"][aria-expanded="true"]'
          )
        );

        toggle.click();
        yield* TestHost.settle;
        expect(toggle.getAttribute("aria-expanded")).toBe("false");
        expect(
          hydrated.container.querySelector(".community-evidence")
        ).toBeNull();
        expect(
          [...hydrated.container.querySelectorAll("li:has(img) h3 a")].map(
            (link) => link.getAttribute("href")
          )
        ).toEqual(ordered.map(({ route }) => route));
      }).pipe(Effect.provide(NodeServices.layer))
  );
});

it.layer(TestHost.layer())("community navigation", (test) => {
  test.effect(
    "Escape closes evidence and browser history restores the selected node",
    () =>
      Effect.gen(function* navigation() {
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

        const original = window.location.href;
        const start = initial(cafe);
        const neighbor = yield* Effect.fromNullishOr(start.selectedEvidenceId);
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            document.body.append(container, payload);
          }),
          () =>
            Effect.sync(() => {
              container.remove();
              payload.remove();
              window.history.replaceState(null, "", original);
            })
        );
        yield* Effect.forkScoped(hydrateAllStars(document));
        yield* TestHost.settle;
        expect(container.dataset.hydrated).toBe("true");
        expect(container.querySelector(".community-evidence")).not.toBeNull();
        container.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
        );
        yield* TestHost.settle;
        expect(container.querySelector(".community-evidence")).toBeNull();

        const pivot = yield* Effect.fromNullishOr(
          container.querySelector<HTMLButtonElement>(
            "#community-branch li button"
          )
        );

        pivot.click();
        yield* TestHost.settle;
        expect(window.location.hash).toBe(`#${encodeURIComponent(neighbor)}`);
        window.history.replaceState(null, "", original);
        window.dispatchEvent(new PopStateEvent("popstate"));
        yield* TestHost.settle;
        expect(
          container
            .querySelector("#community-selection a")
            ?.getAttribute("href")
        ).toBe(cafe.community.nodes[start.selectedNodeId]?.url);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
  );
});
