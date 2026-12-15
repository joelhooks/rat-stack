import * as Cloudflare from "@alchemy.run/cloudflare";
import { Clock, Effect } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import Interest from "../../src/interest/interest-durable-object.js";
import InterestIndex from "../../src/interest/interest-index-durable-object.js";
import { AckBarrier, options } from "./join-ack-barrier.js";

export default class JoinOutboxWorker extends Cloudflare.Worker<JoinOutboxWorker>()(
  "JoinOutboxWorker",
  {
    compatibility: { date: "2026-05-28" },
    dev: { port: 0 },
    main: import.meta.url,
  },
  Effect.gen(function* makeWorker() {
    const interests = yield* Interest;
    const indexes = yield* InterestIndex;
    const barriers = yield* AckBarrier;

    return {
      fetch: Effect.gen(function* fetch() {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const url = new URL(request.url, "https://fixture.example.test");
        const id = url.pathname.slice(1);
        const query = url.searchParams;
        const index = indexes.getByName("index");
        const contact = interests.getByName(id);

        if (query.has("seed")) {
          yield* contact.intakeStore([{ id, sealed: "locator" }]);
          yield* index.noteApplication(id);

          return HttpServerResponse.jsonUnsafe(true);
        }

        if (query.has("barrier")) {
          return HttpServerResponse.jsonUnsafe(
            yield* barriers.getByName(id).exercise(id)
          );
        }

        if (query.has("list")) {
          return HttpServerResponse.jsonUnsafe(yield* index.pendingIds());
        }

        if (query.has("fill")) {
          for (let i = 0; i < 105; i += 1) {
            yield* index.applyPending(`a-${id}-${i}`, 1, false);
          }

          return HttpServerResponse.jsonUnsafe(true);
        }

        if (query.has("seq")) {
          return HttpServerResponse.jsonUnsafe(
            yield* index.applyPending(
              id,
              Number(query.get("seq")),
              query.has("wanted")
            )
          );
        }

        if (query.has("erase")) {
          yield* contact.joinRequestErase(id);

          return HttpServerResponse.jsonUnsafe(true);
        }

        const deadline =
          (yield* Clock.currentTimeMillis) +
          (query.has("short") ? 2500 : 60_000);

        yield* contact.joinSave("sealed", options(id, deadline));

        return HttpServerResponse.jsonUnsafe(deadline);
      }).pipe(
        Effect.catchCause(() =>
          Effect.succeed(HttpServerResponse.empty({ status: 503 }))
        )
      ),
    };
  })
) {}
