import { Command } from "@effect/ui";
import { ResourceNotFound } from "@rat-stack/core/contracts";
import { Effect, Schema } from "effect";

import { Message } from "./message.js";
import { DocumentQueries } from "./queries.js";

export class ReadDoc extends Command.Service<ReadDoc>()("docs/ReadDoc", {
  args: { generation: Schema.Finite, id: Schema.String },
  success: Schema.Union([
    Message.cases.SucceededRead,
    Message.cases.FailedRead,
  ]),
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* makeRead() {
      const queries = yield* DocumentQueries;

      return ({ generation, id }) =>
        queries.read(id).pipe(
          Effect.match({
            onFailure: (error) => {
              const notFound = Schema.is(ResourceNotFound)(error);

              return Message.FailedRead({
                generation,
                message: notFound
                  ? error.message
                  : "The document could not be loaded. Try again in a moment.",
                notFound,
              });
            },
            onSuccess: (document) =>
              Message.SucceededRead({ document, generation }),
          })
        );
    })
  );
}
