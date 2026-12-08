import { searchContract } from "@rat-stack/core/contracts";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { Message } from "../client/docs/message.js";
import {
  searchFormSubmitted,
  searchQueryEdited,
} from "../client/docs/message.js";
import { ReadState, SearchState } from "../client/docs/model.js";
import type { DocsModel } from "../client/docs/model.js";
import { resultCount, searchCopy } from "./docs-copy.js";
import { docsStyles } from "./docs.styles.js";
import { AppRoute } from "./route.js";
import { agentGuideRouter } from "./site-route.js";

type DocsMessage = typeof Message.Type;

type DocsHtml = Html.H<DocsMessage>;

type DocsView = View.Input<DocsMessage>;

const searchResults = (h: DocsHtml, model: DocsModel): DocsView =>
  SearchState.match(model.search, {
    Failed: () =>
      h.p
        .attr("role", "alert")
        .children("Search failed. Try again in a moment."),
    Idle: () => h.p("Matches appear here."),
    Loaded: ({ result }) =>
      h.div(
        h.p(resultCount(result.matches.length, result.total)),
        h.ul.class(docsStyles.results).children(
          ...result.matches.map((match) =>
            h.li
              .key(match.id)
              .class(docsStyles.match)
              .children(
                h.h2(h.a.attr("href", match.routePath).children(match.title)),
                h.p
                  .class(docsStyles.meta)
                  .children(`${match.kind} · ${match.routePath}`),
                h.p(match.description),
                h.p(match.excerpt)
              )
          )
        )
      ),
    Loading: () => h.p("Searching the docs…"),
  });

const searchView = (h: DocsHtml, model: DocsModel) =>
  h.section.attr("aria-label", searchCopy.heading).children(
    h.p(
      `${searchCopy.intro} `,
      h.a.attr("href", agentGuideRouter()).children("The agent guide"),
      ` ${searchCopy.agents}`
    ),
    h.el("noscript").children(searchCopy.noscript),
    h.form
      .attrs({
        action: "/search",
        class: docsStyles.form,
        role: "search",
        toolautosubmit: "",
        tooldescription: searchContract.description,
        toolname: searchContract.name,
      })
      .on("submit", searchFormSubmitted)
      .children(
        h.label
          .attrs({ class: "visually-hidden", for: "docs-query" })
          .children(searchCopy.heading),
        h.input
          .attrs({
            autocomplete: "off",
            class: docsStyles.input,
            id: "docs-query",
            name: "query",
            placeholder: "Try ‘capability’ or ‘Effect’",
            toolparamdescription:
              "Words to find in rat-stack law, lore, skills, and prompts",
            type: "text",
          })
          .value(model.query)
          .on("input", searchQueryEdited),
        h.button
          .attr("type", "submit")
          .disabled(!model.ready)
          .children("Search")
      ),
    h.section
      .attrs({
        "aria-busy": SearchState.is("Loading")(model.search) ? "true" : "false",
        "aria-label": "Matches",
        "aria-live": "polite",
      })
      .children(searchResults(h, model))
  );

const backToSearch = (h: DocsHtml, label: string) =>
  h.p(h.a.attr("href", "/search").children(label));

const readView = (h: DocsHtml, model: DocsModel) =>
  h.section.attr("aria-label", "Document").children(
    backToSearch(h, "← Back to search"),
    ReadState.match(model.read, {
      Failed: ({ message, notFound }) =>
        h.div(
          h.h2(notFound ? "Document not found" : "Document unavailable"),
          h.p.attr("role", "alert").children(message)
        ),
      Idle: () => h.p("Loading the document…"),
      Loaded: ({ document }) =>
        h.article(
          h.h2(document.title),
          h.p
            .class(docsStyles.meta)
            .children(`${document.kind} · ${document.routePath}`),
          h.p(document.description),
          h.p(
            h.a.attr("href", document.routePath).children("Open the full page")
          ),
          h.pre.class(docsStyles.documentText).children(document.text)
        ),
      Loading: () =>
        h.p.attr("role", "status").children("Loading the document…"),
    })
  );

export const view = (h: DocsHtml, model: DocsModel) =>
  AppRoute.match(model.route, {
    NotFound: () =>
      h.section
        .attr("aria-label", "Page not found")
        .children(h.h2("Page not found"), backToSearch(h, "Back to search")),
    Read: () => readView(h, model),
    Search: () => searchView(h, model),
  });
