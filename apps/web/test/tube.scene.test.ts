import { expect, it } from "@effect/vitest";
import { IsoDate } from "@rat-stack/core/contracts";
import { Effect, Option, Schema } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene, ssr } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { Tube } from "../src/client/tube/component.js";
import {
  TubePage,
  embedUrl,
  thumbnailUrl,
  watchUrl,
} from "../src/client/tube/data.js";
import {
  TubeProps,
  tubeSeekEvent,
} from "../src/client/tube/effect-ui-model.js";
import type { TubeCard } from "../src/client/tube/effect-ui-model.js";
import { TubeReaderPage } from "../src/client/tube/reader.js";
import { readerProps } from "../src/server/reader-effect-ui-props.js";
import { readerFlagsFixture } from "./reader-fixture.js";

const id = "SxdOUGdseq4";

const title = "Simple Made Easy";

const card: TubeCard = {
  basis: "transcript",
  channel: "Strange Loop Conference",
  channelUrl: "https://www.youtube.com/@StrangeLoopConf",
  checked: Schema.decodeSync(IsoDate)("2026-11-08"),
  durationSeconds: 3699,
  href: watchUrl(id),
  id,
  published: Schema.decodeSync(IsoDate)("2021-09-02"),
  take: "Simple is not easy.",
  theme: "systems",
  tier: "A",
  title,
  url: watchUrl(id),
};

const play = HtmlLocator.role("button", { name: `Play here: ${title}` });

const iframe = Locator.tag("iframe");

it.effect(
  "a video page keeps summary and concepts while play loads the existing nocookie embed",
  () =>
    Effect.gen(function* videoPage() {
      const page = yield* Schema.decodeEffect(TubePage)({
        basis: "transcript",
        concepts: [{ term: "Simple", route: "/lore/a-clean-playground" }],
        gaps: [],
        sections: [
          { at: 98, note: "The speaker distinguishes simple and easy." },
        ],
        summary: [
          "Simple concerns how many things are intertwined.",
          "Easy concerns what is familiar or close at hand.",
        ],
        written: "2026-11-15",
      });

      const scene = yield* HtmlScene.make(
        Tube,
        TubeProps.cases.Video.make({ related: [], selected: { ...card, page } })
      );

      scene.expect(iframe).toBeAbsent();
      scene
        .expect(HtmlLocator.role("link", { name: "1:38" }))
        .toHaveAttribute("href", `${watchUrl(id)}&t=98s`);
      scene.click(play).resolve(HtmlCommand.Focus, { found: true });
      scene.expect(iframe).toHaveAttribute("src", embedUrl(id));
      scene.expect(HtmlLocator.role("heading", { name: "Summary" })).toExist();
      scene
        .expect(HtmlLocator.role("heading", { name: "Key concepts" }))
        .toExist();
    })
);

it.effect(
  "a rat:tube-seek event plays the listed video from its time and ignores other videos",
  () =>
    Effect.gen(function* seekBridge() {
      const scene = yield* HtmlScene.make(
        Tube,
        TubeProps.cases.Video.make({ related: [], selected: card })
      );

      scene.fireCustomEvent(tubeSeekEvent, {
        detail: { id: "PxIBWjiv3og", seconds: 30 },
      });
      scene.expect(iframe).toBeAbsent();

      scene
        .fireCustomEvent(tubeSeekEvent, { detail: { id, seconds: 98 } })
        .resolve(HtmlCommand.Focus, { found: true });
      scene.expect(iframe).toHaveAttribute("src", embedUrl(id, 98));

      scene
        .fireCustomEvent(tubeSeekEvent, { detail: { id, seconds: "98" } })
        .expectIgnored()
        .expect(iframe)
        .toHaveAttribute("src", embedUrl(id, 98));
    })
);

it.effect(
  "a card links to YouTube and loads no player until the reader presses play",
  () =>
    Effect.gen(function* tubeCard() {
      const scene = yield* HtmlScene.make(
        Tube,
        TubeProps.cases.Index.make({ cards: [card] })
      );

      const watch = HtmlLocator.role("link", { name: title });

      const thumbnail = HtmlLocator.role("img", {
        name: `Video thumbnail for ${title}`,
      });

      scene.expect(iframe).toBeAbsent();
      scene.expect(watch).toHaveAttribute("href", watchUrl(id));
      scene.expect(thumbnail).toHaveAttribute("src", thumbnailUrl(id));
      scene.expect(thumbnail).toHaveAttribute("loading", "lazy");
      scene.expect(thumbnail).toHaveAttribute("referrerpolicy", "no-referrer");
      scene.click(play).resolve(HtmlCommand.Focus, { found: true });
      scene.expect(iframe).toHaveAttribute("src", embedUrl(id));
      scene.expect(iframe).toHaveAttribute("title", title);
      scene
        .expect(iframe)
        .toHaveAttribute(
          "allow",
          "autoplay; encrypted-media; fullscreen; picture-in-picture"
        );
      scene
        .expect(iframe)
        .toHaveAttribute("referrerpolicy", "strict-origin-when-cross-origin");
      scene.expect(play).toBeAbsent();
      scene.expect(watch).toHaveAttribute("href", watchUrl(id));
    })
);

it.layer(TestHost.layer())("Tube adoption", (test) => {
  test.effect(
    "playback focuses the named player and keeps keyed cards in place",
    () =>
      Effect.gen(function* retainTubeFocus() {
        const otherId = "PxIBWjiv3og";

        const flags = {
          ...readerFlagsFixture,
          copyPrompts: [],
          tube: Option.some({
            playing: Option.none(),
            selected: Option.none(),
            videos: [
              { ...card, slug: "simple-made-easy" },
              {
                ...card,
                id: otherId,
                slug: "another-talk",
                title: "Another talk",
                url: watchUrl(otherId),
              },
            ],
          }),
        };

        const { adopted, container } = yield* ssr(
          TubeReaderPage,
          readerProps(flags)
        );

        expect(adopted).toEqual(["/ReaderPage", "/ReaderPage/Tube[]"]);

        const first = yield* Effect.fromNullishOr(
          container.querySelector<HTMLButtonElement>(`#video-${id} button`)
        );

        const second = yield* Effect.fromNullishOr(
          container.querySelector<HTMLButtonElement>(`#video-${otherId} button`)
        );

        const focused = yield* Effect.fromNullishOr(
          container.querySelector<HTMLAnchorElement>(`#video-${id} h3 a`)
        );

        const cards = [...container.querySelectorAll("li[id^=video-]")];
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            document.body.append(container);
          }),
          () =>
            Effect.sync(() => {
              container.remove();
            })
        );
        first.focus();
        expect(document.activeElement).toBe(first);

        first.click();
        yield* TestHost.settle;
        expect(container.querySelector("iframe")?.getAttribute("src")).toBe(
          embedUrl(id)
        );
        expect(document.activeElement?.getAttribute("aria-label")).toBe(
          `Player: ${title}`
        );
        second.focus();
        second.click();
        yield* TestHost.settle;
        expect(container.querySelectorAll("iframe")).toHaveLength(1);
        expect(container.querySelector("iframe")?.getAttribute("src")).toBe(
          embedUrl(otherId)
        );
        expect([...container.querySelectorAll("li[id^=video-]")]).toEqual(
          cards
        );
        expect(container.querySelector(`#video-${id} h3 a`)).toBe(focused);
        expect(document.activeElement?.getAttribute("aria-label")).toBe(
          "Player: Another talk"
        );
      })
  );
});
