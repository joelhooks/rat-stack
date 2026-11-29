import * as Domain from "@alchemy.run/domain";
import { Effect, Schema } from "effect";

import { PageOrRevisionNotFound } from "../Rejections.rejection.ts";
import { Revision, WikiId } from "../WikiValues.ts";
import { WikiIndex } from "./WikiIndex.projection.ts";
import { WikiIndexStore } from "./WikiIndexStore.ts";

const siteInput = { site: WikiId };

const pageInput = { ...siteInput, route: Schema.NonEmptyString };

const rejects = [PageOrRevisionNotFound] as const;

const PublishedPage = Schema.TaggedStruct("Page", {
  revision: Revision,
  route: Schema.String,
  title: Schema.String,
  text: Schema.String,
});

const PublishedRedirect = Schema.TaggedStruct("Redirect", {
  revision: Revision,
  route: Schema.String,
  destination: Schema.String,
});

export class WikiPage extends Domain.Query(
  "WikiPage",
  {
    input: pageInput,
    success: Schema.Union([PublishedPage, PublishedRedirect]),
    waitsFor: [WikiIndex],
    rejects,
  },
  { description: "Read a published wiki page or its authored redirect." }
) {}

export const WikiPageLive = WikiPage.toLayer(
  Effect.gen(function* wikiPageHandler() {
    const index = yield* WikiIndexStore;

    return Effect.fn("WikiPage.get")(function* readPage({ site, route }) {
      const found = yield* index.get(site);

      if (found === undefined) {
        return yield* new PageOrRevisionNotFound({ kind: "site", value: site });
      }

      const { revision, pages, redirects } = found.head;

      const redirect = Object.hasOwn(redirects, route)
        ? redirects[route]
        : undefined;

      if (redirect !== undefined) {
        return PublishedRedirect.make({
          revision,
          route,
          destination: redirect.destination,
        });
      }

      const page = Object.hasOwn(pages, route) ? pages[route] : undefined;
      const title = found.titles.get(route);

      if (page === undefined || title === undefined) {
        return yield* new PageOrRevisionNotFound({
          kind: "page",
          value: route,
        });
      }

      return PublishedPage.make({ revision, route, title, text: page.text });
    });
  })
);
