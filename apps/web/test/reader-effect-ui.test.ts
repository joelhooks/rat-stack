import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Option, Path, Ref, Schema } from "effect";
import { TestClock } from "effect/testing";
import { BrowserHost, HtmlServer } from "effect/ui/html";
import { HtmlLocator, HtmlScene, ssr } from "effect/ui/html/testing";
import { Story, TestHost } from "effect/ui/testing";

import { compileLegacyReaderPage } from "../scripts/reader-effect-ui-legacy.js";
import { MotionDemo } from "../src/client/motion/effect-ui.js";
import { MotionReaderPage } from "../src/client/motion/reader.js";
import { ReaderBlock } from "../src/client/reader-document.js";
import {
  ClipboardFailure,
  ReaderClipboard,
} from "../src/client/reader-effect-ui/clipboard.js";
import {
  CopyReaderText,
  DetectClipboard,
  WaitBeforeCopyReset,
} from "../src/client/reader-effect-ui/command.js";
import { ReaderPage } from "../src/client/reader-effect-ui/component.js";
import { ReaderMessage } from "../src/client/reader-effect-ui/model.js";
import { ReaderFlags } from "../src/client/reader/model.js";
import { motionStyles } from "../src/features/motion/motion.styles.js";
import { renderEffectUiReader } from "../src/server/reader-effect-ui-page.js";
import { readerProps } from "../src/server/reader-effect-ui-props.js";
import { missingReaderBody } from "./reader-body-parity.js";
import { promptFixture, readerFlagsFixture } from "./reader-fixture.js";
import { readerTestAssets } from "./reader-render-fixture.js";

const { id, text } = promptFixture;

const detected = ReaderMessage.CompletedDetectClipboard({ available: true });

const reset = ReaderMessage.CompletedWaitBeforeCopyReset({ id });

const failed = ReaderMessage.FailedCopyReaderText({ id });

const copied = ReaderMessage.SucceededCopyReaderText({ id });

const clicked = ReaderMessage.ClickedCopy({ id });

it.effect(
  "the copy story detects availability, ignores duplicates, retries a failure and resets a success",
  () =>
    Effect.gen(function* clipboardStory() {
      const props = readerProps(readerFlagsFixture);
      const story = yield* Story.make(ReaderPage, props);
      story.expectExact(DetectClipboard);
      expect(story.model.clipboard).toBe("unknown");
      story.keepPending(DetectClipboard).send(clicked);
      expect(story.model.copyStatuses[id]).toBeUndefined();
      story.resolve(
        DetectClipboard,
        ReaderMessage.CompletedDetectClipboard({ available: false })
      );
      expect(story.model.clipboard).toBe("unavailable");
      story.send(clicked);
      expect(story.model.copyStatuses[id]).toBeUndefined();
      story.send(detected);
      story.send(ReaderMessage.ClickedCopy({ id: "missing" }));
      story.send(clicked).expectExact(CopyReaderText.make({ id, text }));
      expect(story.model.copyStatuses[id]).toBe("copying");
      story.keepPending(CopyReaderText).send(clicked);
      story.resolve(CopyReaderText, failed);
      expect(story.model.copyStatuses[id]).toBe("failed");
      story.send(clicked).expectExact(CopyReaderText.make({ id, text }));
      story
        .resolve(CopyReaderText, copied)
        .expectExact(WaitBeforeCopyReset.make({ id }));
      expect(story.model.copyStatuses[id]).toBe("copied");
      story.keepPending(WaitBeforeCopyReset).send(clicked);
      story.resolve(WaitBeforeCopyReset, reset);
      expect(story.model.copyStatuses[id]).toBeUndefined();
    })
);

it.effect("the projected prompt scene announces both copy outcomes", () =>
  Effect.gen(function* clipboardScene() {
    const page = yield* flagsAt("/prompts/hill-climb");
    const prompt = yield* Effect.fromNullishOr(page.copyPrompts[0]);
    const scene = yield* HtmlScene.make(ReaderPage, readerProps(page));
    const button = HtmlLocator.role("button", { name: prompt.label });
    const status = HtmlLocator.role("status");
    const command = CopyReaderText.make({ id: prompt.id, text: prompt.text });
    const failure = ReaderMessage.FailedCopyReaderText({ id: prompt.id });
    const success = ReaderMessage.SucceededCopyReaderText({ id: prompt.id });

    const expiry = ReaderMessage.CompletedWaitBeforeCopyReset({
      id: prompt.id,
    });

    scene.expect(button).toBeAbsent();
    scene.expectExact(DetectClipboard).resolve(DetectClipboard, detected);
    scene.expect(button).toHaveAttribute("data-copied", "false");
    scene.click(button).expectExact(command).resolve(CopyReaderText, failure);
    scene
      .expect(status)
      .toHaveText("Copy failed. Select the text and copy it.");
    scene.click(button).expectExact(command).resolve(CopyReaderText, success);
    scene.expect(button).toHaveAttribute("data-copied", "true");
    scene.expect(status).toHaveText("Copied ✓");
    scene.expectExact(WaitBeforeCopyReset).resolve(WaitBeforeCopyReset, expiry);
    scene.expect(button).toHaveAttribute("data-copied", "false");
  }).pipe(Effect.provide(NodeServices.layer))
);

it.effect(
  "projected missing references keep each specific fallback and raw blocks are refused",
  () =>
    Effect.gen(function* missingReferences() {
      const input = {
        ...readerFlagsFixture,
        blocks: [
          ReaderBlock.cases.CopyPrompt.make({ id: "retired-prompt" }),
          ReaderBlock.cases.CodeFence.make({
            language: "ts",
            meta: "",
            value: "gone",
          }),
          ReaderBlock.cases.Snippet.make({
            at: "0".repeat(40),
            lines: "1-3",
            path: "apps/web/src/gone.ts",
            repo: "rat-stack",
          }),
        ],
      };

      const rejected = yield* Effect.flip(
        renderEffectUiReader(input, readerTestAssets)
      );

      expect(rejected._tag).toBe("UnprojectedReaderBlocks");

      const projected = yield* compileLegacyReaderPage(input);

      const { html } = yield* HtmlServer.renderToHtml(
        ReaderPage,
        readerProps(projected)
      );

      const document = new DOMParser().parseFromString(html, "text/html");
      expect(projected.blocks).toEqual([]);
      expect(document.querySelector("h1")?.textContent).toBe("Rat Stack");

      for (const message of [
        "The retired-prompt prompt is not in this page.",
        "This code block is not in the built page.",
        "The excerpt apps/web/src/gone.ts lines 1-3 is not in the built page.",
      ]) {
        expect(
          [...document.querySelectorAll(".reader-missing")].map(
            (node) => node.textContent
          )
        ).toContain(message);
      }
    })
);

it.effect(
  "projected Figure blocks render adaptive pictures and plain figures",
  () =>
    Effect.gen(function* figureProjection() {
      const input = {
        ...readerFlagsFixture,
        blocks: [
          ReaderBlock.cases.Figure.make({
            alt: "Light and dark sketch",
            className: "home-sketch",
            darkSrc: "/home/one-typed-program-dark.webp",
            height: 1024,
            src: "/home/one-typed-program-light.webp",
            width: 1536,
          }),
          ReaderBlock.cases.Figure.make({
            alt: "Cartridges photo",
            height: 745,
            src: "/lore/cartridges/snes-sfam-cartridges.jpg",
            width: 1400,
          }),
        ],
      };

      const projected = yield* compileLegacyReaderPage(input);

      const { html } = yield* HtmlServer.renderToHtml(
        ReaderPage,
        readerProps(projected)
      );

      const document = new DOMParser().parseFromString(html, "text/html");
      const figures = [...document.querySelectorAll("figure")];

      expect(figures).toHaveLength(2);
      expect(figures[0]?.getAttribute("class")).toBe("home-sketch");
      expect(
        figures[0]?.querySelector("picture > source")?.getAttribute("srcset")
      ).toBe("/home/one-typed-program-dark.webp");
      expect(
        figures[0]?.querySelector("picture > img")?.getAttribute("src")
      ).toBe("/home/one-typed-program-light.webp");
      expect(figures[1]?.querySelector("picture")).toBeNull();
      expect(figures[1]?.querySelector("img")?.getAttribute("src")).toBe(
        "/lore/cartridges/snes-sfam-cartridges.jpg"
      );
    })
);

const readReaderFlags = Effect.fnUntraced(function* readReaderFlags(
  file: string
) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;

  const json = yield* fs.readFileString(
    paths.resolve(import.meta.dirname, "../dist", file)
  );

  return yield* Schema.decodeEffect(
    Schema.fromJsonString(Schema.Array(ReaderFlags))
  )(json);
});

const readerPages = readReaderFlags("reader-pages.json");

const flagsAt = (path: string) =>
  readerPages.pipe(
    Effect.flatMap((pages) =>
      Effect.fromNullishOr(pages.find((page) => page.page.path === path))
    )
  );

it.effect(
  "mounting without server HTML creates SVG elements and preserves viewBox",
  () =>
    Effect.gen(function* mountMotionClient() {
      const container = document.createElement("div");
      const root = yield* BrowserHost.mountEffect(MotionDemo, {}, container);

      yield* root.adopted;

      const stage = container.querySelector('svg[viewBox="0 0 300 180"]');
      const plot = container.querySelector('svg[viewBox="-6 -45 112 190"]');

      for (const element of [
        stage,
        stage?.querySelector("circle"),
        plot,
        plot?.querySelector("polyline"),
      ]) {
        expect(element?.namespaceURI).toBe("http://www.w3.org/2000/svg");
      }
    })
);

it.layer(TestHost.layer())((test) => {
  test.effect("SSR adopts the learn prompt with a manual copy fallback", () =>
    Effect.gen(function* adoptLearnPrompt() {
      const page = yield* flagsAt("/learn");
      const props = readerProps(page);
      const rendered = yield* ssr(ReaderPage, props);
      const prompt = rendered.container.querySelector(".prompt");
      const learn = page.copyPrompts.find((entry) => entry.id === "learn");

      expect(rendered.adopted).toEqual(["/ReaderPage"]);
      expect(learn?.text).toBeTruthy();
      expect(prompt?.querySelector("summary")?.textContent).toBe(
        "See the prompt"
      );
      expect(prompt?.querySelector("details pre code")?.textContent).toBe(
        learn?.text
      );
      expect(
        prompt?.querySelector<HTMLButtonElement>("button.copy")?.dataset.text
      ).toBe(learn?.text);
    }).pipe(Effect.provide(NodeServices.layer))
  );

  test.effect(
    "the hydrated block prompt keeps its focused button through failure, retry and reset",
    () =>
      Effect.gen(function* focusedBlockPrompt() {
        const page = yield* flagsAt("/prompts/hill-climb");
        const prompt = yield* Effect.fromNullishOr(page.copyPrompts[0]);

        const writes = yield* Ref.make<readonly string[]>([]);

        const clipboard = {
          available: Effect.succeed(true),
          write: (value: string) =>
            Ref.modify(writes, (earlier) => [
              earlier.length === 0
                ? Effect.fail(
                    new ClipboardFailure({
                      cause: new DOMException("Denied", "NotAllowedError"),
                    })
                  )
                : Effect.void,
              [...earlier, value],
            ]).pipe(Effect.flatten),
        };

        const rendered = yield* ssr(ReaderPage, readerProps(page)).pipe(
          Effect.provideService(ReaderClipboard, clipboard)
        );

        yield* Effect.acquireRelease(
          Effect.sync(() => {
            document.body.append(rendered.container);
          }),
          () =>
            Effect.sync(() => {
              rendered.container.remove();
            })
        );

        const button = yield* Effect.fromNullishOr(
          rendered.container.querySelector<HTMLButtonElement>("button.copy")
        );

        const status = yield* Effect.fromNullishOr(
          rendered.container.querySelector(".copy-status")
        );

        button.focus();
        expect(document.activeElement).toBe(button);
        button.click();
        yield* TestHost.settle;
        expect(status.textContent).toBe(
          "Copy failed. Select the text and copy it."
        );
        expect(document.activeElement).toBe(button);

        button.click();
        yield* TestHost.settle;
        expect(yield* Ref.get(writes)).toEqual([prompt.text, prompt.text]);
        expect(status.textContent).toBe("Copied ✓");
        expect(document.activeElement).toBe(button);

        yield* TestClock.adjust("2 seconds");
        expect(status.textContent).toBe("");
        expect(button.dataset.copied).toBe("false");
        expect(document.activeElement).toBe(button);
      }).pipe(Effect.provide(NodeServices.layer))
  );

  test.effect(
    "SSR adopts the reader and the motion demo without replacing the stage",
    () =>
      Effect.gen(function* adoptMotionReader() {
        const page = yield* flagsAt("/systems/motion");
        const result = yield* ssr(MotionReaderPage, readerProps(page));
        expect(result.adopted).toHaveLength(2);

        const dot = result.container.querySelector(
          `svg circle[class="${motionStyles.tween}"]`
        );

        expect(dot?.namespaceURI).toBe("http://www.w3.org/2000/svg");
        expect(dot?.getAttribute("cx")).toBe("150");
      }).pipe(Effect.provide(NodeServices.layer))
  );

  test.effect("SSR adopts the lore heading and its related article link", () =>
    Effect.gen(function* adoptLore() {
      const page = yield* flagsAt("/lore/services-capture-dependencies");
      const props = readerProps(page);
      const rendered = yield* ssr(ReaderPage, props);
      expect(rendered.adopted).toEqual(["/ReaderPage"]);
      expect(rendered.container.querySelector("h1")?.textContent).toBe(
        page.heading
      );

      const main = yield* Effect.fromNullishOr(
        rendered.container.querySelector("main")
      );

      const nodes = yield* Option.match(page.bodyNodes, {
        onNone: () => Effect.die(new Error("Missing lore body")),
        onSome: Effect.succeed,
      });

      expect(missingReaderBody(main, nodes)).toEqual([]);
      expect(main.querySelector('a[href="/lore/error-model"]')).not.toBeNull();
      expect(main.querySelector("figure.code-snippet")).not.toBeNull();
    }).pipe(Effect.provide(NodeServices.layer))
  );
});

it.layer(TestHost.layer())((test) => {
  test.effect(
    "home adopts the shared chrome and uses native copy button tab order instead of Foldkit's explicit tabindex",
    () =>
      Effect.gen(function* adoptHome() {
        const page = yield* flagsAt("/");
        const rendered = yield* ssr(ReaderPage, readerProps(page));

        expect(rendered.adopted).toEqual(["/ReaderPage"]);
        expect(
          rendered.container.querySelector(
            'header nav[aria-label="Primary navigation"] a[href="/"]'
          )?.textContent
        ).toBe("🐀 Rat Stack");
        expect(
          rendered.container.querySelector("main pre code")
        ).not.toBeNull();
        expect(
          rendered.container.querySelector<HTMLButtonElement>(
            "main button.copy"
          )?.tabIndex
        ).toBe(0);
        expect(
          rendered.container.querySelector("main button.copy[tabindex]")
        ).toBeNull();
        expect(
          rendered.container.querySelector('footer a[href="/prompts"]')
            ?.textContent
        ).toBe("prompts");
      }).pipe(Effect.provide(NodeServices.layer))
  );

  test.effect(
    "reader navigation and agent pointers follow the published guide",
    () =>
      Effect.gen(function* guideLinks() {
        const { page } = readerFlagsFixture;

        for (const enabled of [false, true]) {
          const discoveryLinks = enabled ? page.metadata.discoveryLinks : [];

          const props = readerProps({
            ...readerFlagsFixture,
            page: { ...page, metadata: { ...page.metadata, discoveryLinks } },
          });

          const { container } = yield* ssr(ReaderPage, props);
          expect(
            container.querySelector('nav a[href="/llms.txt"]') !== null
          ).toBe(enabled);
          expect(container.querySelector(".agent-pointer") !== null).toBe(
            enabled
          );
          expect(
            container.querySelector('nav a[href="/search"]')
          ).not.toBeNull();
        }
      })
  );
});
