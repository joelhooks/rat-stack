import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { Message } from "./message.js";
import { DocumentQueries } from "./queries.js";

export class ReadDoc extends Command.Service<ReadDoc>()("docs/ReadDoc", {
  args: { generation: Schema.Finite, id: Schema.String },
  success: Schema.Union([
    Message.cases.SucceededRead,
    Message.cases.FoundNoDocument,
    Message.cases.FailedRead,
  ]),
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* makeRead() {
      const queries = yield* DocumentQueries;

      return ({ generation, id }) =>
        queries.read(id).pipe(
          Effect.map((document) =>
            Message.SucceededRead({ document, generation })
          ),
          Effect.catchTag("ResourceNotFound", ({ message }) =>
            Effect.succeed(Message.FoundNoDocument({ generation, message }))
          ),
          Effect.orElseSucceed(() =>
            Message.FailedRead({
              generation,
              message:
                "The document could not be loaded. Try again in a moment.",
            })
          )
        );
    })
  );
}
