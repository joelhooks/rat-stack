import { Option, Schema } from "effect";
import { Html } from "effect/ui/html";

import { view } from "../../features/app.js";
import { AppRoute, docsSearchUrl, parseRoute } from "../../features/route.js";
import { ReadDoc, ReplaceUrl, SearchDocs } from "./command.js";
import { locationChanges } from "./location.js";
import { Message } from "./message.js";
import {
  DocsProps,
  initialModel,
  Model,
  ReadState,
  SearchState,
} from "./model.js";

const sameRoute = Schema.toEquivalence(AppRoute);

export const DocsPage = Html.component({
  name: "DocsPage",
  props: DocsProps,
  model: Model,
  message: Message,
}).make({
  init: () => initialModel,
  subscriptions: () => [locationChanges],
  update: {
    ChangedUrl: ($, { draft, href }) => {
      const route = parseRoute(href);

      if ($.model.ready && sameRoute($.model.route, route)) {
        return $.model;
      }

      const generation = $.model.generation + 1;

      const next = $.set({
        ...$.model,
        generation,
        query: draft ?? $.model.query,
        ready: true,
        read: ReadState.Idle(),
        route,
        search: SearchState.is("Loading")($.model.search)
          ? SearchState.Idle()
          : $.model.search,
      });

      return AppRoute.match(route, {
        NotFound: () => next,
        Read: ({ id }) =>
          id.trim().length === 0
            ? next.evolve({
                read: ReadState.Failed({
                  message: "No document was selected.",
                }),
              })
            : next
                .evolve({ read: ReadState.Loading() })
                .run(ReadDoc.make({ generation, id })),
        Search: ({ q }) => {
          const query = Option.getOrElse(q, () => "").trim();

          return query.length === 0
            ? next
            : next
                .evolve({
                  query: draft ?? query,
                  search: SearchState.Loading(),
                })
                .run(SearchDocs.make({ generation, query }));
        },
      });
    },
    CompletedReplaceUrl: ($) => $.model,
    FailedRead: ($, { generation, message }) =>
      generation === $.model.generation
        ? $.evolve({ read: ReadState.Failed({ message }) })
        : $.model,
    FailedSearch: ($, { generation }) =>
      generation === $.model.generation
        ? $.evolve({ search: SearchState.Failed() })
        : $.model,
    FoundNoDocument: ($, { generation, message }) =>
      generation === $.model.generation
        ? $.evolve({ read: ReadState.Missing({ message }) })
        : $.model,
    SubmittedSearch: ($, { value }) => {
      const query = value.trim();

      if (query.length === 0) {
        return $.model;
      }

      const generation = $.model.generation + 1;

      return $.evolve({
        generation,
        query,
        route: AppRoute.Search({ q: Option.some(query) }),
        search: SearchState.Loading(),
      }).run(
        SearchDocs.make({ generation, query }),
        ReplaceUrl.make({ url: docsSearchUrl(query) })
      );
    },
    SucceededRead: ($, { generation, document }) =>
      generation === $.model.generation
        ? $.evolve({ read: ReadState.Loaded({ document }) })
        : $.model,
    SucceededSearch: ($, { generation, result }) =>
      generation === $.model.generation
        ? $.evolve({ search: SearchState.Loaded({ result }) })
        : $.model,
    UpdatedQuery: ($, { value }) => $.evolve({ query: value }),
  },
  view: (h, model) => view(h, model, h.props.showAgentGuide ?? true),
});
