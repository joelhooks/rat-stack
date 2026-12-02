import { Command } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";

import { Message } from "./message.js";
import { DocumentQueries } from "./queries.js";
import { ReadDoc } from "./read-command.js";

export { ReadDoc } from "./read-command.js";

export class SearchDocs extends Command.Service<SearchDocs>()(
  "docs/SearchDocs",
  {
    args: { generation: Schema.Finite, query: Schema.String },
    success: Schema.Union([
      Message.cases.SucceededSearch,
      Message.cases.FailedSearch,
    ]),
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* makeSearch() {
      const queries = yield* DocumentQueries;

      return ({ generation, query }) =>
        queries.search(query).pipe(
          Effect.map((result) =>
            Message.SucceededSearch({ generation, result })
          ),
          Effect.orElseSucceed(() => Message.FailedSearch({ generation }))
        );
    })
  );
}

export const docsCommands = Layer.mergeAll(
  ReadDoc.layer,
  SearchDocs.layer
).pipe(Layer.provide(DocumentQueries.layer));

export const ReplaceUrl = Command.make(
  "docs/ReplaceUrl",
  { args: { url: Schema.String } },
  ({ url }) =>
    Effect.sync(() => {
      window.history.replaceState(window.history.state, "", url);

      return Message.CompletedReplaceUrl();
    })
);
