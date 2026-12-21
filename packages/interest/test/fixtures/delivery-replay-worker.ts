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

        const seqParam = query.get("seq");
        const seq = Number(seqParam);

        const validSeq =
          seqParam !== null && Number.isSafeInteger(seq) && seq >= 0;

        if (query.has("begin")) {
          if (!validSeq) {
            return HttpServerResponse.empty({ status: 400 });
          }

          return HttpServerResponse.jsonUnsafe(
            yield* recipient.begin(key, seq)
          );
        }

        if (query.has("trace")) {
          return HttpServerResponse.text(yield* recipient.exportTrace());
        }

        if (query.has("dropped")) {
          return HttpServerResponse.jsonUnsafe(yield* recipient.dropped());
        }

        if (query.has("clear")) {
          yield* recipient.clearTrace();

          return HttpServerResponse.empty();
        }

        if (query.has("restart")) {
          yield* recipient.restart(query.has("seq") ? seq : undefined);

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
          const shadow = query.has("shadow");

          if (shadow && !validSeq) {
            return HttpServerResponse.empty({ status: 400 });
          }

          const attempt = Number(query.get("attempt"));

          const outcome = yield* shadow
            ? recipient.shadowApply(key, attempt, seq, {
                enabled: query.get("shadow") === "on",
                duplicate: query.has("duplicate"),
                reject: query.has("reject"),
                loseAck: query.has("loseAck"),
              })
            : recipient.apply(key, attempt);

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
