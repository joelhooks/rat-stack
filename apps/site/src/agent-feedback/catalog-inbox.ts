import { FeedbackId } from "@rat-stack/catalog/Feedback/Feedback.id";
import { OperatorApi } from "@rat-stack/catalog/OperatorApi.api";
import {
  FEEDBACK_OFFLINE,
  FEEDBACK_UNCONFIRMED,
  FeedbackOffline,
  FeedbackUnconfirmed,
} from "@rat-stack/core/feedback";
import type { FeedbackInbox, QueuedFeedback } from "@rat-stack/core/feedback";
import { Effect, Redacted, Schema } from "effect";
import { FetchHttpClient } from "effect/http";

import { CATALOG_SERVICE_ORIGIN } from "../suggestions/catalog-queue.js";
import type { ServiceFetcher } from "../suggestions/catalog-queue.js";

const offline = () => new FeedbackOffline({ message: FEEDBACK_OFFLINE });

const unconfirmed = () =>
  new FeedbackUnconfirmed({ message: FEEDBACK_UNCONFIRMED });

export const catalogFeedbackInbox = (
  fetcher: ServiceFetcher,
  token: Redacted.Redacted
): (typeof FeedbackInbox)["Service"] => ({
  available: true,
  record: Effect.fn("FeedbackInbox.record")(
    function* record(feedback: QueuedFeedback) {
      const id = yield* Schema.decodeEffect(FeedbackId)(feedback.id).pipe(
        Effect.mapError(offline)
      );

      const api = yield* OperatorApi.clientHttp(CATALOG_SERVICE_ORIGIN);

      const receipt = yield* api.RecordFeedback(
        id,
        {
          feedback: feedback.report,
          observedAt: feedback.observedAt,
          submission: feedback.submission,
        },
        { headers: { authorization: `Bearer ${Redacted.value(token)}` } }
      );

      return { outcome: receipt.reply.outcome };
    },
    (_) => Effect.scoped(_),
    Effect.timeout("10 seconds"),
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.Fetch, (input, init) =>
      fetcher.fetch(new Request(input, init))
    ),
    Effect.catchTag("Unauthorized", () =>
      Effect.logWarning("feedback inbox refused the operator token").pipe(
        Effect.andThen(Effect.fail(offline()))
      )
    ),
    Effect.catchTags({
      RpcClientError: () => Effect.fail(unconfirmed()),
      TimeoutError: () => Effect.fail(unconfirmed()),
    }),
    Effect.tapError((failure) =>
      Effect.logWarning("feedback inbox write failed", { tag: failure._tag })
    ),
    Effect.catchDefect(() => Effect.fail(unconfirmed()))
  ),
});
