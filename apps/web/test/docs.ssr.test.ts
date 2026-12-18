import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Deferred, Effect, FileSystem, Logger, Path } from "effect";
import { ssr } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";

import { publicPaths } from "../../site/src/content-routes.js";
import { bootDocs } from "../src/client/docs/boot.js";
import {
  docsCommands,
  ReadDoc,
  SearchDocs,
} from "../src/client/docs/command.js";
import { DocsPage } from "../src/client/docs/component.js";
import { hydrateDocs } from "../src/client/docs/hydration.js";
import { Message } from "../src/client/docs/message.js";
import {
  docsHandoffId,
  docsRootId,
  initialModel,
} from "../src/client/docs/model.js";
import { changedUrl, docsResult } from "./docs-fixture.js";

const builtDocs = Effect.gen(function* builtDocs() {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const html = yield* fs.readFileString(
    path.resolve(import.meta.dirname, "../dist/client/search/index.html")
  );

  return new DOMParser().parseFromString(html, "text/html");
});

const declarativeTool = (
  form: HTMLFormElement | null,
  input: HTMLInputElement | null | undefined
) => ({
  autosubmit: form?.hasAttribute("toolautosubmit"),
  described: input?.hasAttribute("toolparamdescription"),
  name: form?.getAttribute("toolname"),
});

it.live(
  "the built search page has an accessible form, head and valid links",
  () =>
    Effect.gen(function* builtDocsInvariants() {
      const page = yield* builtDocs;
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Path.Path;

      const files = new Set(
        yield* fs.readDirectory(
          paths.resolve(import.meta.dirname, "../dist/client"),
          { recursive: true }
        )
      );

      const form = page.querySelector<HTMLFormElement>("form[role=search]");
      const input = form?.querySelector<HTMLInputElement>("input[name=query]");
      const status = page.querySelector('[aria-label="Matches"]');

      expect(form?.getAttribute("action")).toBe("/search");
      expect(form?.method).toBe("get");
      expect(declarativeTool(form, input)).toEqual({
        autosubmit: true,
        described: true,
        name: "search",
      });
      expect(input?.labels?.[0]?.textContent?.trim()).toBe("Search the docs");
      expect(status?.getAttribute("aria-live")).toBe("polite");
      expect(status?.getAttribute("aria-busy")).toBe("false");
      expect(page.querySelector(`#${docsRootId}`)).not.toBeNull();
      expect(
        page.querySelector(`script#${docsHandoffId}[type="application/json"]`)
          ?.textContent
      ).toBeTruthy();
      expect(
        page.querySelector('script[type="module"][src*="/docs-effect-ui-"]')
      ).not.toBeNull();

      const origin = "https://ratstack.sh";

      const canonical = page.querySelector<HTMLLinkElement>(
        "link[rel=canonical]"
      );

      expect(canonical?.href).toBe(`${origin}/search`);
      expect(page.title.trim()).not.toBe("");

      for (const selector of [
        "[name=description]",
        '[property="og:title"]',
        '[property="og:image"]',
        '[name="twitter:card"]',
      ]) {
        expect(
          page.querySelector<HTMLMetaElement>(`meta${selector}`)?.content,
          selector
        ).toBeTruthy();
      }

      const ids = [...page.querySelectorAll("[id]")].map(({ id }) => id);
      expect(new Set(ids).size).toBe(ids.length);

      for (const link of page.querySelectorAll("a[href]")) {
        const url = new URL(
          link.getAttribute("href") ?? "",
          `${origin}/search`
        );

        if (url.origin === origin) {
          const pathname = url.pathname.replaceAll(/^\/|\/$/gu, "");

          const isDataRoute =
            paths.extname(url.pathname) !== "" &&
            publicPaths({ resources: [] }).some(
              (route) => route === url.pathname
            );

          expect(
            files.has(pathname) ||
              files.has(paths.join(pathname, "index.html")) ||
              isDataRoute,
            url.href
          ).toBe(true);
        }
      }
    }).pipe(Effect.provide(NodeServices.layer))
);

const mountedDocs = Effect.acquireRelease(
  builtDocs.pipe(
    Effect.map((page) => {
      const originalUrl = window.location.href;
      const children = [...document.body.childNodes];
      const handoff = page.querySelector(`script#${docsHandoffId}`);

      expect(handoff).not.toBeNull();

      if (handoff !== null) {
        document.head.append(handoff);
      }

      window.history.replaceState(null, "", "/search");
      document.body.replaceChildren(...page.body.childNodes);

      return { children, handoff, originalUrl };
    })
  ),
  ({ children, handoff, originalUrl }) =>
    Effect.sync(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide"));
      handoff?.remove();
      document.body.replaceChildren(...children);
      window.history.replaceState(null, "", originalUrl);
      Reflect.deleteProperty(document, "modelContext");
    })
);

it.live(
  "boots the shipped handoff, preserves the draft, and registers WebMCP",
  () =>
    Effect.gen(function* builtHandoff() {
      yield* mountedDocs;

      const root = yield* Effect.fromNullishOr(
        document.querySelector<HTMLElement>(`#${docsRootId}`)
      );

      const input = yield* Effect.fromNullishOr(
        root.querySelector<HTMLInputElement>("input[name=query]")
      );

      const button = yield* Effect.fromNullishOr(
        root.querySelector<HTMLButtonElement>("button[type=submit]")
      );

      expect(button.disabled).toBe(true);
      input.value = "typed before hydration";

      const registered = new Set<string>();
      const tools = yield* Deferred.make<null>();
      Object.defineProperty(document, "modelContext", {
        configurable: true,
        value: {
          registerTool({ name }: { name: string }) {
            registered.add(name);

            if (registered.has("search") && registered.has("read")) {
              Deferred.doneUnsafe(tools, Effect.succeed(null));
            }
          },
        },
      });

      const ready = yield* Deferred.make<null>();
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const observer = new MutationObserver(() => {
            if (root.dataset.hydrated === "true" && !button.disabled) {
              Deferred.doneUnsafe(ready, Effect.succeed(null));
            }
          });

          observer.observe(root, { attributes: true, subtree: true });

          return observer;
        }),
        (observer) =>
          Effect.sync(() => {
            observer.disconnect();
          })
      );

      yield* Effect.forkScoped(bootDocs(document));
      yield* Deferred.await(ready);
      yield* Deferred.await(tools);
      expect(root.querySelector("input[name=query]")).toBe(input);
      expect(input.value).toBe("typed before hydration");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
);

it.live(
  "missing handoff logs an error and leaves the server form disabled",
  () =>
    Effect.gen(function* missingDocsHandoff() {
      yield* mountedDocs;
      document.querySelector(`#${docsHandoffId}`)?.remove();

      const errors: unknown[] = [];

      const logger = Logger.make(({ logLevel, message }) => {
        if (logLevel === "Error") {
          errors.push(message);
        }
      });

      yield* hydrateDocs(document).pipe(Effect.provide(Logger.layer([logger])));
      expect(errors).toEqual([
        ["Docs hydration failed: missing root, handoff, or browser window"],
      ]);
      expect(document.querySelector("[data-hydrated]")).toBeNull();
      expect(
        document.querySelector("button[type=submit][disabled]")
      ).not.toBeNull();
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
);

it.effect(
  "the docs client adopts the idle server view without running RPC",
  () =>
    Effect.gen(function* docsAdoption() {
      const hydrated = yield* ssr(DocsPage, {});

      expect(hydrated.adopted).toEqual(["/DocsPage"]);
      expect(
        hydrated.container.querySelector('a[href="/llms.txt"]')
      ).not.toBeNull();
      expect(hydrated.model).toEqual(initialModel);
      expect(hydrated.commands).toEqual([]);
      expect(
        hydrated.container.querySelector("#docs-query")?.getAttribute("value")
      ).toBe("");
    }).pipe(Effect.provide([TestHost.layer(), docsCommands]))
);

it.effect(
  "search hydrates without guide links or noscript guidance when discovery is absent",
  () =>
    Effect.gen(function* withoutGuide() {
      const hydrated = yield* ssr(DocsPage, { showAgentGuide: false });
      expect(hydrated.adopted).toEqual(["/DocsPage"]);
      expect(hydrated.container.querySelector("#docs-query")).not.toBeNull();
      expect(hydrated.container.innerHTML).not.toMatch(
        /llms\.txt|agent guide/iu
      );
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
      expect(
        container
          .querySelector('[aria-label="Matches"]')
          ?.getAttribute("aria-busy")
      ).toBe("true");

      yield* Deferred.succeed(nextReply, null);
      yield* TestHost.settle;
      expect(visibleMatches()).toEqual(["second", "first"]);
    }).pipe(Effect.provide(TestHost.layer()))
);
