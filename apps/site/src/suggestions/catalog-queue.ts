import { ItemId } from "@rat-stack/catalog/Item/Item.id";
import { OperatorApi } from "@rat-stack/catalog/OperatorApi.api";
import {
  SUGGESTIONS_OFFLINE,
  SuggestionsOffline,
} from "@rat-stack/core/suggest";
import type {
  QueuedSuggestion,
  SuggestionQueue,
} from "@rat-stack/core/suggest";
import { Effect, Redacted, Schema } from "effect";
import { FetchHttpClient } from "effect/http";

export interface ServiceFetcher {
  readonly fetch: (request: Request) => Promise<Response>;
}

export const CATALOG_SERVICE_ORIGIN = "https://catalog.internal/";

const offline = () => new SuggestionsOffline({ message: SUGGESTIONS_OFFLINE });

export const catalogSuggestionQueue = (
  fetcher: ServiceFetcher,
  token: Redacted.Redacted
): (typeof SuggestionQueue)["Service"] => ({
  available: true,
  record: (suggestion: QueuedSuggestion) =>
    Effect.gen(function* recordSuggestion() {
      const item = yield* Schema.decodeEffect(ItemId)(suggestion.item);
      const api = yield* OperatorApi.clientHttp(CATALOG_SERVICE_ORIGIN);

      const detail = {
        kind: suggestion.kind,
        reason: suggestion.reason,
        sources: suggestion.sources,
      };

      const receipt = yield* api.RecordSuggestion(
        item,
        {
          observedAt: suggestion.observedAt,
          suggestion:
            suggestion.route === undefined
              ? detail
              : { ...detail, route: suggestion.route },
        },
        { headers: { authorization: `Bearer ${Redacted.value(token)}` } }
      );

      return { outcome: receipt.reply.outcome };
    }).pipe(
      Effect.scoped,
      Effect.timeout("10 seconds"),
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FetchHttpClient.Fetch, (input, init) =>
        fetcher.fetch(new Request(input, init))
      ),
      Effect.tapCause(() => Effect.logWarning("suggestion queue write failed")),
      Effect.catchCause(() => Effect.fail(offline()))
    ),
});
