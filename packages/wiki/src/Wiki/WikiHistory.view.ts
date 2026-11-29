import * as Domain from "@alchemy.run/domain";
import { Effect, Schema } from "effect";

import type { WikiRevisionPublished } from "./batch.ts";
import { Operator } from "./Operator.context.ts";
import { OperatorToken } from "./Operator.middleware.ts";
import { PageOrRevisionNotFound } from "./Rejections.rejection.ts";
import { Wiki } from "./Wiki.aggregate.ts";
import { WikiRevisionRecorded } from "./WikiRevisionRecorded.event.ts";
import { Revision } from "./WikiValues.ts";

const HistoryState = Schema.Struct({
  headRevision: Revision,
  revisions: Schema.Array(WikiRevisionRecorded),
});

const summarizeRevision = ({ delta }: WikiRevisionPublished) =>
  new WikiRevisionRecorded({
    revision: delta.revision,
    restoredRevision: delta.restoredRevision,
    changedPages: delta.pages.map(({ route }) => route),
    changedRedirects: delta.redirects.map(({ route }) => route),
  });

export class WikiHistory extends Domain.View(
  "WikiHistory",
  {
    from: [Wiki],
    key: Wiki,
    middleware: [OperatorToken],
    rejects: [PageOrRevisionNotFound],
    initial: { headRevision: 0, revisions: [] },
    state: HistoryState,
    events: [WikiRevisionRecorded],
    emit: {
      WikiRevisionPublished: summarizeRevision,
    },
    evolve: {
      WikiRevisionPublished: (state, event) => ({
        headRevision: event.delta.revision,
        revisions: [...state.revisions, summarizeRevision(event)],
      }),
    },
  },
  {
    description:
      "Operator-only revision log, rebuilt from accepted wiki events.",
  }
) {}

export const WikiHistoryLive = WikiHistory.toLayer(
  Effect.succeed(
    Effect.fn(function* wikiHistoryRead(request) {
      const { sites } = yield* Operator;

      return yield* Object.hasOwn(sites, request.key.id)
        ? Effect.void
        : new PageOrRevisionNotFound({ kind: "site", value: request.key.id });
    })
  )
);
