import { NodeServices } from "@effect/platform-node";
import { BrowserHost } from "@effect/ui/html";
import { HtmlLocator, HtmlScene, ssr } from "@effect/ui/html/testing";
import { Story, TestHost } from "@effect/ui/testing";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path, Schema } from "effect";
import { TestClock } from "effect/testing";
import { renderToString } from "foldkit/experimental/server";
import { vi } from "vitest";

import { Model as MotionDemoModel } from "../src/client/motion/effect-ui-model.js";
import { MotionDemo } from "../src/client/motion/effect-ui.js";
import { MotionReaderPage } from "../src/client/motion/reader.js";
import {
  CopyReaderText,
  DetectClipboard,
  WaitBeforeCopyReset,
} from "../src/client/reader-effect-ui/command.js";
import { ReaderPage } from "../src/client/reader-effect-ui/component.js";
import {
  ReaderHandoff,
  readerHandoffId,
  ReaderMessage,
} from "../src/client/reader-effect-ui/model.js";
import { init } from "../src/client/reader/init.js";
import { ReaderFlags } from "../src/client/reader/model.js";
import { motionStyles } from "../src/features/motion/motion.styles.js";
import { view } from "../src/features/reader.js";
import {
  renderDocument,
  withReaderHead,
} from "../src/server/reader-document.js";
import {
  isBlockReaderRoute,
  readerProps,
  readerSupportsEffectUi,
} from "../src/server/reader-effect-ui-props.js";
import { promptFixture, readerFlagsFixture } from "./reader-fixture.js";
import { normalizeFoldkitCopyTabOrder } from "./reader-parity-dom.js";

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

const parse = (html: string) =>
  new DOMParser().parseFromString(html, "text/html");

const contentHead = (page: Document) =>
  [
    ...page.head.querySelectorAll(
      'title, meta, link[rel="canonical"], script[type="application/ld+json"]'
    ),
  ].map((element) => element.outerHTML);

const textOf = (root: ParentNode) =>
  [...root.querySelectorAll("header, main, footer")].map((node) =>
    (node.textContent ?? "").replaceAll(/\s+/gu, " ").trim()
  );

const pageStructure = (root: ParentNode) =>
  [
    ...root.querySelectorAll(
      "header, header *, main, main *, footer, footer *"
    ),
  ].map((node) => [
    node.localName,
    ...[...node.attributes]
      .map(({ name, value }) => [name, value])
      .toSorted(([left = ""], [right = ""]) => left.localeCompare(right)),
  ]);

const mainExcerptText = (root: ParentNode) =>
  [...root.querySelectorAll("main a[href], main pre")].map(
    (node) => node.textContent
  );

const homeUsesNativeCopyTabOrder = (actual: Document, legacy: Document) => {
  const legacyCopy = legacy.querySelectorAll('main button.copy[tabindex="0"]');

  expect(legacyCopy.length).toBeGreaterThan(0);
  expect(actual.querySelectorAll("main button.copy")).toHaveLength(
    legacyCopy.length
  );
  expect(actual.querySelector("main button.copy[tabindex]")).toBeNull();

  normalizeFoldkitCopyTabOrder(legacy);
};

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

const foldkit = (flags: typeof ReaderFlags.Type) =>
  renderToString(
    { Flags: ReaderFlags, init, view },
    { flags, isHydratable: false }
  );

const otherBlockOwners = new Set(["/", "/search", "/systems/motion"]);

it("a lore reader document with unprojected blocks still needs Foldkit", () => {
  const flags = {
    ...readerFlagsFixture,
    page: { ...readerFlagsFixture.page, path: "/lore/future-blocks" },
  };

  expect(readerSupportsEffectUi(flags)).toBe(false);
});

it.live.prop(
  "every packaged block reader route preserves Foldkit's content and metadata",
  { start: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 })) },
  ({ start }) =>
    Effect.gen(function* blockParity() {
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Path.Path;
      const legacyPages = yield* readReaderFlags("reader-block-pages.json");
      const pages = yield* readerPages;
      const scoped = pages.filter(({ page }) => isBlockReaderRoute(page.path));

      const pending = legacyPages.filter(
        ({ page }) => !isBlockReaderRoute(page.path)
      );

      expect(scoped.length).toBeGreaterThan(0);
      expect(isBlockReaderRoute("/resources")).toBe(false);
      expect(
        pending.filter(({ page }) => !otherBlockOwners.has(page.path))
      ).toEqual([]);
      expect(
        pages
          .filter(({ blocks }) => blocks.length > 0)
          .map(({ page }) => page.path)
      ).toEqual(pending.map(({ page }) => page.path));

      const scopedPaths = new Set(scoped.map(({ page }) => page.path));

      expect(
        legacyPages.filter(
          ({ page }) =>
            isBlockReaderRoute(page.path) && !scopedPaths.has(page.path)
        )
      ).toEqual([]);
      expect(
        legacyPages.some(({ page }) => isBlockReaderRoute(page.path))
      ).toBe(true);

      const originalByPath = new Map(
        legacyPages.map((flags) => [flags.page.path, flags])
      );

      const offset = start % scoped.length;
      const visit = [...scoped.slice(offset), ...scoped.slice(0, offset)];

      for (const flags of visit) {
        const { path } = flags.page;
        const original = originalByPath.get(path) ?? flags;

        const html = yield* fs.readFileString(
          paths.resolve(import.meta.dirname, `../dist/client${path}/index.html`)
        );

        const actual = parse(html);
        const legacy = yield* foldkit(original);

        const expected = parse(
          renderDocument(withReaderHead(legacy, original), {
            entryScript: "/assets/app.js",
            modulePreloads: [],
            stylesheets: [],
          })
        );

        expect(actual.querySelector("#reader-effect-ui"), path).not.toBeNull();
        expect(actual.querySelector("[data-foldkit-app]"), path).toBeNull();
        expect(contentHead(actual), path).toEqual(contentHead(expected));
        expect(textOf(actual), path).toEqual(textOf(expected));

        normalizeFoldkitCopyTabOrder(expected);

        const actualStructure = pageStructure(actual);
        const expectedStructure = pageStructure(expected);

        const mismatch = actualStructure.findIndex(
          (node, index) =>
            JSON.stringify(node) !== JSON.stringify(expectedStructure[index])
        );

        if (mismatch !== -1) {
          expect(
            actualStructure[mismatch],
            `${path}: element ${mismatch}`
          ).toEqual(expectedStructure[mismatch]);
        }

        expect(actualStructure.length, path).toBe(expectedStructure.length);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  { arbitrary: { runs: 1, maxShrinks: 0 }, timeout: 30_000 }
);

it.live.prop(
  "every packaged lore and systems page preserves Foldkit's content and metadata",
  { start: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 })) },
  ({ start }) =>
    Effect.gen(function* packagedParity() {
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Path.Path;
      const client = paths.resolve(import.meta.dirname, "../dist/client");
      const pages = yield* readerPages;

      const lore = pages.filter(
        ({ page }) => page.path === "/lore" || page.path.startsWith("/lore/")
      );

      expect(lore.length).toBeGreaterThan(1);
      expect(
        lore.flatMap((flags) =>
          readerSupportsEffectUi(flags) ? [] : [flags.page.path]
        )
      ).toEqual([]);

      const systems = pages.filter(
        ({ page }) =>
          page.path === "/systems" || page.path.startsWith("/systems/")
      );

      const areas = yield* fs.readDirectory(
        paths.resolve(import.meta.dirname, "../../../.brain/areas")
      );

      const expectedSystems = [
        "/systems",
        ...areas
          .filter((file) => file.endsWith(".mdfx") || file.endsWith(".svx"))
          .map(
            (file) => `/systems/${paths.basename(file, paths.extname(file))}`
          ),
      ];

      expect(systems.map(({ page }) => page.path).toSorted()).toEqual(
        expectedSystems.toSorted()
      );
      expect(
        systems.flatMap((flags) =>
          readerSupportsEffectUi(flags) ? [] : [flags.page.path]
        )
      ).toEqual(["/systems/motion"]);

      const legacyHome = yield* fs
        .readFileString(
          paths.resolve(import.meta.dirname, "../dist/reader-home-legacy.json")
        )
        .pipe(
          Effect.flatMap(
            Schema.decodeEffect(Schema.fromJsonString(ReaderFlags))
          )
        );

      const readerRoutePages = [legacyHome, ...lore, ...systems];

      const offset = start % readerRoutePages.length;

      const visit = [
        ...readerRoutePages.slice(offset),
        ...readerRoutePages.slice(0, offset),
      ];

      yield* Effect.forEach(
        visit,
        (flags) =>
          Effect.gen(function* compareReaderPage() {
            const { path } = flags.page;
            const isMotion = path === "/systems/motion";

            const html = yield* fs.readFileString(
              paths.join(client, path, "index.html")
            );

            const actual = parse(html);
            const legacy = yield* foldkit(flags);

            const expected = parse(
              renderDocument(withReaderHead(legacy, flags), {
                entryScript: "/assets/app.js",
                modulePreloads: [],
                stylesheets: [],
              })
            );

            expect(
              actual.querySelector("#reader-effect-ui"),
              path
            ).not.toBeNull();
            expect(actual.querySelector("[data-foldkit-app]"), path).toBeNull();

            if (isMotion) {
              expect(
                actual.querySelector(
                  'script[type="module"][src^="/assets/motion-effect-ui-"]'
                ),
                path
              ).not.toBeNull();

              const handoff = yield* Schema.decodeEffect(
                Schema.fromJsonString(ReaderHandoff)
              )(actual.querySelector(`#${readerHandoffId}`)?.textContent ?? "");

              const motion = yield* Schema.decodeUnknownEffect(MotionDemoModel)(
                handoff.state["/ReaderPage/MotionDemo[motion-demo]"]
              );

              expect(motion.target).toBe("centre");
              expect(motion.motion.springs.chaser.position).toEqual([150, 90]);
            }

            expect(actual.documentElement.lang, path).toBe(
              expected.documentElement.lang
            );
            expect(contentHead(actual), path).toEqual(contentHead(expected));
            expect(textOf(actual), path).toEqual(textOf(expected));

            if (path === "/") {
              expect(mainExcerptText(actual)).toEqual(
                mainExcerptText(expected)
              );
              homeUsesNativeCopyTabOrder(actual, expected);
            }

            const actualStructure = pageStructure(actual);
            const expectedStructure = pageStructure(expected);

            const mismatch = actualStructure.findIndex(
              (node, index) =>
                JSON.stringify(node) !==
                JSON.stringify(expectedStructure[index])
            );

            if (mismatch !== -1) {
              expect(
                actualStructure[mismatch],
                `${path}: element ${mismatch}`
              ).toEqual(expectedStructure[mismatch]);
            }

            expect(actualStructure.length, path).toBe(expectedStructure.length);
          }),
        { discard: true }
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  { arbitrary: { runs: 1, maxShrinks: 0 }, timeout: 30_000 }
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

        const writes: string[] = [];

        const writeText = (value: string) =>
          writes.push(value) === 1
            ? Promise.reject(new DOMException("Denied", "NotAllowedError"))
            : Promise.resolve();

        yield* Effect.acquireRelease(
          Effect.sync(() =>
            vi.stubGlobal("navigator", { clipboard: { writeText } })
          ),
          () => Effect.sync(() => vi.unstubAllGlobals())
        );

        const rendered = yield* ssr(ReaderPage, readerProps(page));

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
        expect(writes).toEqual([prompt.text, prompt.text]);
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

  test.effect(
    "SSR adopts the real lore DOM with the same text, headings and links",
    () =>
      Effect.gen(function* adoptLore() {
        const page = yield* flagsAt("/lore/services-capture-dependencies");
        const props = readerProps(page);
        const legacy = yield* foldkit(page);
        const expected = parse(legacy.html);
        const rendered = yield* ssr(ReaderPage, props);
        expect(rendered.adopted).toEqual(["/ReaderPage"]);
        expect(textOf(rendered.container)).toEqual(textOf(expected));
        expect(pageStructure(rendered.container)).toEqual(
          pageStructure(expected)
        );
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
});
