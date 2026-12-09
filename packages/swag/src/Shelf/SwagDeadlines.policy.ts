import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ExpireRequest } from "./ExpireRequest.command.ts";
import { RequestShipped } from "./MarkShipped.command.ts";
import { PurgeContact } from "./PurgeContact.command.ts";
import { Shelf } from "./Shelf.aggregate.ts";
import { QualifiedRequestReceived } from "./SubmitQualifiedRequest.command.ts";
import { RequestReceived } from "./SubmitRequest.command.ts";

export class SwagDeadlines extends Domain.Policy(
  "SwagDeadlines",
  {
    from: Shelf,
    on: [RequestReceived, QualifiedRequestReceived, RequestShipped],
  },
  {
    description:
      "Arm each pending request's 14-day expiry and each shipped address's 30-day deletion on the Shelf's own alarm.",
  }
) {}

export const SwagDeadlinesLive = SwagDeadlines.toLayer(
  Effect.gen(function* swagDeadlinesHandler() {
    const shelves = yield* Shelf;

    return Effect.fn("SwagDeadlines.arm")(function* arm({ source, event }) {
      if (
        Schema.is(RequestReceived)(event) ||
        Schema.is(QualifiedRequestReceived)(event)
      ) {
        yield* shelves.schedule(
          source,
          new ExpireRequest({ requestId: event.requestId }),
          {
            at: DateTime.makeUnsafe(event.expiresAt),
            commandId: `expire-${event.requestId}`,
          }
        );

        return;
      }

      yield* shelves.schedule(
        source,
        new PurgeContact({ requestId: event.requestId }),
        {
          at: DateTime.makeUnsafe(event.purgeAt),
          commandId: `purge-${event.requestId}`,
        }
      );
    });
  })
);
