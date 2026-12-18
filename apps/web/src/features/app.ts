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
import { resultCount, searchableKinds, searchCopy } from "./docs-copy.js";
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

const searchView = (h: DocsHtml, model: DocsModel, showAgentGuide: boolean) =>
  h.section.attr("aria-label", searchCopy.heading).children(
    showAgentGuide
      ? h.p(
          `${searchCopy.intro} `,
          h.a.attr("href", agentGuideRouter()).children("The agent guide"),
          ` ${searchCopy.agents}`
        )
      : h.p(searchCopy.intro),
    h.p(
      h.a
        .attr("href", "/lore/a-browser-send-follows-one-path")
        .children("How this works"),
      " · ",
      h.a
        .attr("href", "/lore/error-model#how-do-i-handle-errors-in-effect")
        .children("How search handles invalid filters")
    ),
    h
      .el("noscript")
      .children(
        showAgentGuide
          ? searchCopy.noscript
          : "Search runs in your browser and needs JavaScript."
      ),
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
            toolparamdescription: `Words to find in rat-stack's ${searchableKinds}`,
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

const readFailure = (h: DocsHtml, heading: string, message: string) =>
  h.div(h.h2(heading), h.p.attr("role", "alert").children(message));

const readView = (h: DocsHtml, model: DocsModel) =>
  h.section.attr("aria-label", "Document").children(
    backToSearch(h, "← Back to search"),
    ReadState.match(model.read, {
      Failed: ({ message }) => readFailure(h, "Document unavailable", message),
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
      Missing: ({ message }) => readFailure(h, "Document not found", message),
    })
  );

export const view = (h: DocsHtml, model: DocsModel, showAgentGuide: boolean) =>
  AppRoute.match(model.route, {
    NotFound: () =>
      h.section
        .attr("aria-label", "Page not found")
        .children(h.h2("Page not found"), backToSearch(h, "Back to search")),
    Read: () => readView(h, model),
    Search: () => searchView(h, model, showAgentGuide),
  });
