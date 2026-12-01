import { HtmlLocator, HtmlScene, ssr } from "@effect/ui/html/testing";
import { Locator, TestHost } from "@effect/ui/testing";
import { expect, it } from "@effect/vitest";
import { IsoDate } from "@rat-stack/core/contracts";
import { Effect, Option, Schema } from "effect";

import { ReaderPage } from "../src/client/reader-effect-ui/component.js";
import { Tube } from "../src/client/tube/component.js";
import {
  TubePage,
  embedUrl,
  thumbnailUrl,
  watchUrl,
} from "../src/client/tube/data.js";
import type { TubeProps } from "../src/client/tube/effect-ui-model.js";
import { readerProps } from "../src/server/reader-effect-ui-props.js";
import { readerFlagsFixture } from "./reader-fixture.js";

const id = "SxdOUGdseq4";

const title = "Simple Made Easy";

const props: typeof TubeProps.Type = {
  selected: Option.none(),
  videos: [
    {
      basis: "transcript",
      channel: "Strange Loop Conference",
      channelUrl: "https://www.youtube.com/@StrangeLoopConf",
      checked: Schema.decodeSync(IsoDate)("2026-11-08"),
      durationSeconds: 3699,
      id,
      slug: "simple-made-easy",
      published: Schema.decodeSync(IsoDate)("2021-09-02"),
      take: "Simple is not easy.",
      theme: "systems",
      tier: "A",
      title,
      url: watchUrl(id),
    },
  ],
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

      const scene = yield* HtmlScene.make(Tube, {
        ...props,
        selected: Option.some(id),
        videos: props.videos.map((video) => ({ ...video, page })),
      });

      scene.expect(iframe).toBeAbsent();
      scene
        .expect(HtmlLocator.role("link", { name: "1:38" }))
        .toHaveAttribute("href", `${watchUrl(id)}&t=98s`);
      scene.click(play);
      scene.expect(iframe).toHaveAttribute("src", embedUrl(id));
      scene.expect(HtmlLocator.role("heading", { name: "Summary" })).toExist();
      scene
        .expect(HtmlLocator.role("heading", { name: "Key concepts" }))
        .toExist();
    })
);

it.effect(
  "a card links to YouTube and loads no player until the reader presses play",
  () =>
    Effect.gen(function* tubeCard() {
      const scene = yield* HtmlScene.make(Tube, props);
      const watch = HtmlLocator.role("link", { name: title });

      const thumbnail = HtmlLocator.role("img", {
        name: `Video thumbnail for ${title}`,
      });

      scene.expect(iframe).toBeAbsent();
      scene.expect(watch).toHaveAttribute("href", watchUrl(id));
      scene.expect(thumbnail).toHaveAttribute("src", thumbnailUrl(id));
      scene.expect(thumbnail).toHaveAttribute("loading", "lazy");
      scene.expect(thumbnail).toHaveAttribute("referrerpolicy", "no-referrer");
      scene.click(play);
      scene.expect(iframe).toHaveAttribute("src", embedUrl(id));
      scene.expect(play).toBeAbsent();
      scene.expect(watch).toHaveAttribute("href", watchUrl(id));
    })
);

it.layer(TestHost.layer())("Tube adoption", (test) => {
  test.effect(
    "switching playback keeps the focused link on a keyed card in place",
    () =>
      Effect.gen(function* retainTubeFocus() {
        const otherId = "PxIBWjiv3og";

        const flags = {
          ...readerFlagsFixture,
          copyPrompts: [],
          tube: Option.some({
            ...props,
            playing: Option.none(),
            videos: props.videos.flatMap((video) => [
              video,
              {
                ...video,
                id: otherId,
                slug: "another-talk",
                title: "Another talk",
                url: watchUrl(otherId),
              },
            ]),
          }),
        };

        const { adopted, container } = yield* ssr(
          ReaderPage,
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
        focused.focus();
        expect(document.activeElement).toBe(focused);

        first.click();
        yield* TestHost.settle;
        expect(container.querySelector("iframe")?.getAttribute("src")).toBe(
          embedUrl(id)
        );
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
        expect(document.activeElement).toBe(focused);
      })
  );
});
