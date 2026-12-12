import { it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { ReadDoc, ReplaceUrl, SearchDocs } from "../src/client/docs/command.js";
import { DocsPage } from "../src/client/docs/component.js";
import { Message } from "../src/client/docs/message.js";
import {
  changedUrl,
  docsDocument,
  docsResult,
  readPath,
} from "./docs-fixture.js";

const searchBox = HtmlLocator.role("textbox", { name: "Search the docs" });

const searchButton = HtmlLocator.role("button", { name: "Search" });

const notice = HtmlLocator.role("alert");

const resultLink = (name: string) => HtmlLocator.role("link", { name });

it.effect(
  "search preloads ?q=, submits a trimmed query and hides old results until the next result",
  () =>
    Effect.gen(function* searchScene() {
      const scene = yield* HtmlScene.make(DocsPage, {});

      scene.expect(Locator.text("Matches appear here.")).toExist();
      scene.subscription("location", changedUrl("/search?q=cartridge"));
      scene.expectHas(SearchDocs.make({ generation: 1, query: "cartridge" }));
      scene.expect(searchBox).toHaveValue("cartridge");
      scene.expect(Locator.text("Searching the docs…")).toExist();
      scene.resolve(
        SearchDocs,
        Message.SucceededSearch({
          generation: 1,
          result: docsResult("cartridges"),
        })
      );
      scene.expect(Locator.text("1 result")).toExist();
      scene
        .expect(resultLink("cartridges"))
        .toHaveAttribute("href", "/lore/cartridges");

      scene.type(searchBox, " capability ").submit(searchBox);
      scene.expectExact(
        SearchDocs.make({ generation: 2, query: "capability" }),
        ReplaceUrl.make({ url: "/search?q=capability" })
      );
      scene.expect(resultLink("cartridges")).toBeAbsent();
      scene.expect(Locator.text("Searching the docs…")).toExist();
      scene.resolve(ReplaceUrl, Message.CompletedReplaceUrl());
      scene.resolve(
        SearchDocs,
        Message.SucceededSearch({
          generation: 2,
          result: docsResult("capabilities"),
        })
      );
      scene
        .expect(resultLink("capabilities"))
        .toHaveAttribute("href", "/lore/capabilities");
      scene.expect(resultLink("cartridges")).toBeAbsent();
      scene.expectNone();
    })
);

it.effect("the search button submits and a search failure shows an alert", () =>
  Effect.gen(function* failedSearch() {
    const scene = yield* HtmlScene.make(DocsPage, {});
    scene.subscription("location", changedUrl("/search"));
    scene.type(searchBox, "capability").click(searchButton);
    scene.resolve(ReplaceUrl, Message.CompletedReplaceUrl());
    scene.resolve(SearchDocs, Message.FailedSearch({ generation: 2 }));
    scene.expect(notice).toHaveText("Search failed. Try again in a moment.");
    scene.expectNone();
  })
);

it.effect(
  "a direct read dispatches the capability and displays the document and its links",
  () =>
    Effect.gen(function* readDocument() {
      const scene = yield* HtmlScene.make(DocsPage, {});
      scene.subscription("location", changedUrl(readPath));
      scene
        .expect(HtmlLocator.role("status"))
        .toHaveText("Loading the document…");
      scene.expectHas(ReadDoc.make({ generation: 1, id: docsDocument.id }));
      scene.resolve(
        ReadDoc,
        Message.SucceededRead({ document: docsDocument, generation: 1 })
      );
      scene
        .expect(HtmlLocator.role("heading", { name: docsDocument.title }))
        .toExist();
      scene.expect(Locator.text(docsDocument.text)).toExist();
      scene
        .expect(resultLink("Open the full page"))
        .toHaveAttribute("href", docsDocument.routePath);
      scene
        .expect(resultLink("← Back to search"))
        .toHaveAttribute("href", "/search");
      scene.expectNone();
    })
);

it.effect(
  "a missing selection, failed read, and unknown route each show a return path",
  () =>
    Effect.gen(function* failedRead() {
      const scene = yield* HtmlScene.make(DocsPage, {});

      scene.subscription("location", changedUrl("/search?id="));
      scene.expect(notice).toHaveText("No document was selected.");
      scene
        .expect(resultLink("← Back to search"))
        .toHaveAttribute("href", "/search");
      scene.expectNone();

      scene.subscription("location", changedUrl(readPath));
      scene.resolve(
        ReadDoc,
        Message.FoundNoDocument({
          generation: 2,
          message: "Resource missing",
        })
      );
      scene
        .expect(HtmlLocator.role("heading", { name: "Document not found" }))
        .toExist();
      scene.expect(notice).toHaveText("Resource missing");

      scene.subscription("location", changedUrl("/search?id=offline"));
      scene.resolve(
        ReadDoc,
        Message.FailedRead({ generation: 3, message: "Try again later." })
      );
      scene
        .expect(HtmlLocator.role("heading", { name: "Document unavailable" }))
        .toExist();
      scene.expect(notice).toHaveText("Try again later.");

      scene.subscription("location", changedUrl("/unknown"));
      scene
        .expect(HtmlLocator.role("heading", { name: "Page not found" }))
        .toExist();
      scene
        .expect(resultLink("Back to search"))
        .toHaveAttribute("href", "/search");
      scene.expectNone();
    })
);
