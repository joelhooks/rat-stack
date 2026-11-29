import * as Domain from "@alchemy.run/domain";
import { Effect, Schema } from "effect";

import { PageOrRevisionNotFound } from "../Rejections.rejection.ts";
import { Revision, WikiId } from "../WikiValues.ts";
import { WikiIndex } from "./WikiIndex.projection.ts";
import { WikiIndexStore } from "./WikiIndexStore.ts";

const siteInput = { site: WikiId };

const pageInput = { ...siteInput, route: Schema.NonEmptyString };

const rejects = [PageOrRevisionNotFound] as const;

export class WikiBacklinks extends Domain.Query(
  "WikiBacklinks",
  {
    input: pageInput,
    success: Schema.Struct({
      revision: Revision,
      links: Schema.Array(
        Schema.Struct({ route: Schema.String, context: Schema.String })
      ),
    }),
    waitsFor: [WikiIndex],
    rejects,
  },
  { description: "Read source-sentence backlinks to a published page." }
) {}

export const WikiBacklinksLive = WikiBacklinks.toLayer(
  Effect.gen(function* wikiBacklinksHandler() {
    const index = yield* WikiIndexStore;

    return Effect.fn("WikiBacklinks.get")(function* readBacklinks({
      site,
      route,
    }) {
      const found = yield* index.get(site);

      if (found === undefined) {
        return yield* new PageOrRevisionNotFound({ kind: "site", value: site });
      }

      if (!Object.hasOwn(found.head.pages, route)) {
        return yield* new PageOrRevisionNotFound({
          kind: "page",
          value: route,
        });
      }

      return {
        revision: found.head.revision,
        links: [...(found.backlinks.get(route) ?? [])].map(
          ([from, context]) => ({ route: from, context })
        ),
      };
    });
  })
);
