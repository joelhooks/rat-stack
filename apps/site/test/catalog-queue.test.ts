import * as Domain from "@alchemy.run/domain";
import { expect, it } from "@effect/vitest";
import { Catalog, CatalogHandlers } from "@rat-stack/catalog/Catalog.model";
import { CatalogMemory } from "@rat-stack/catalog/Catalog/CatalogMemory";
import { Operator } from "@rat-stack/catalog/Operator.context";
import {
  OperatorToken,
  Unauthorized,
} from "@rat-stack/catalog/Operator.middleware";
import { OperatorApi } from "@rat-stack/catalog/OperatorApi.api";
import { SuggestionsOffline } from "@rat-stack/core/suggest";
import type { QueuedSuggestion } from "@rat-stack/core/suggest";
import { DateTime, Effect, Layer, Redacted } from "effect";
import { HttpRouter } from "effect/http";

import { catalogSuggestionQueue } from "../src/suggestions/catalog-queue.js";
import type { ServiceFetcher } from "../src/suggestions/catalog-queue.js";

const token = "synthetic-catalog-token-that-must-not-leak";

const bearerOnly = Layer.succeed(OperatorToken, (effect, { headers }) =>
  headers.authorization === `Bearer ${token}`
    ? Effect.provideService(effect, Operator, { authenticated: true })
    : Effect.fail(new Unauthorized())
);

const catalogRoutes = Layer.unwrap(
  Effect.gen(function* hostCatalog() {
    const api = yield* OperatorApi;

    return HttpRouter.add("*", "/*", api.fetch);
  })
).pipe(
  Layer.provide(
    bearerOnly.pipe(
      Layer.provideMerge(
        Catalog.layer(CatalogHandlers.pipe(Layer.provide(CatalogMemory)))
      ),
      Layer.provide(Domain.InMemory)
    )
  )
);

const catalogService = Effect.gen(function* serveCatalog() {
  const { dispose, handler } = HttpRouter.toWebHandler(catalogRoutes, {
    disableLogger: true,
  });

  yield* Effect.addFinalizer(() => Effect.promise(dispose));

  const respond: (request: Request) => Promise<Response> = handler;

  return { fetch: respond } satisfies ServiceFetcher;
});

const suggestion = (
  observedAt: DateTime.Utc,
  reason: string
): QueuedSuggestion => ({
  item: "https://example.com/release",
  kind: "news",
  observedAt,
  reason,
  route: undefined,
  sources: ["https://example.com/release"],
});

it.effect(
  "records through the Operator API, merges a repeat and fails closed without leaking the token",
  () =>
    Effect.gen(function* queueThroughCatalog() {
      const catalog = yield* catalogService;
      const now = yield* DateTime.now;
      const queue = catalogSuggestionQueue(catalog, Redacted.make(token));

      expect(queue.available).toBe(true);

      expect(yield* queue.record(suggestion(now, "A release"))).toEqual({
        outcome: "new",
      });
      expect(yield* queue.record(suggestion(now, "Again"))).toEqual({
        outcome: "merged",
      });

      const wrongToken = yield* Effect.flip(
        catalogSuggestionQueue(
          catalog,
          Redacted.make("synthetic-wrong-token")
        ).record(suggestion(now, "Wrong token"))
      );

      const unreachable = yield* Effect.flip(
        catalogSuggestionQueue(
          { fetch: () => Promise.reject(new Error(`refused ${token}`)) },
          Redacted.make(token)
        ).record(suggestion(now, "No catalog"))
      );

      for (const failure of [wrongToken, unreachable]) {
        expect(failure).toBeInstanceOf(SuggestionsOffline);
        expect(JSON.stringify(failure)).not.toContain(token);
        expect(String(failure)).not.toContain(token);
      }
    }).pipe(Effect.scoped)
);
