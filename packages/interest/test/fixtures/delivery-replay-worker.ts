import * as Cloudflare from "@alchemy.run/cloudflare";
import { Effect } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import { DeliveryRecipient } from "./delivery-recipient.js";

export default class DeliveryReplayWorker extends Cloudflare.Worker<DeliveryReplayWorker>()(
  "DeliveryReplayWorker",
  {
    compatibility: { date: "2026-05-28" },
    dev: { port: 0 },
    main: import.meta.url,
  },
  Effect.gen(function* makeWorker() {
    const recipients = yield* DeliveryRecipient;

    return {
      fetch: Effect.gen(function* fetch() {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const url = new URL(request.url, "https://fixture.example.test");
        const id = url.pathname.slice(1);
        const query = url.searchParams;
        const key = query.get("key") ?? id;
        const recipient = recipients.getByName(id);

        if (query.has("restart")) {
          yield* recipient.restart();

          return HttpServerResponse.empty();
        }

        if (query.has("close")) {
          return HttpServerResponse.jsonUnsafe(
            yield* recipient.close(
              key,
              Number(query.get("close")),
              query.get("remoteEffect") === "not-applied"
                ? "not-applied"
                : "unknown"
            )
          );
        }

        if (query.has("attempt")) {
          const outcome = yield* recipient.apply(
            key,
            Number(query.get("attempt"))
          );

          return query.has("loseAck")
            ? HttpServerResponse.empty({ status: 504 })
            : HttpServerResponse.jsonUnsafe(outcome);
        }

        return HttpServerResponse.jsonUnsafe(yield* recipient.inspect(key));
      }).pipe(
        Effect.catchCause(() =>
          Effect.succeed(HttpServerResponse.empty({ status: 503 }))
        )
      ),
    };
  })
) {}
