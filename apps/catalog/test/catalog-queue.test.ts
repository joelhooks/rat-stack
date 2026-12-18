import * as Domain from "@alchemy.run/domain";
import { expect, it } from "@effect/vitest";
import { Catalog, CatalogHandlers } from "@rat-stack/catalog/Catalog.model";
import { CatalogMemory } from "@rat-stack/catalog/Catalog/CatalogMemory";
import { OperatorApi } from "@rat-stack/catalog/OperatorApi.api";
import {
  FeedbackGate,
  FeedbackInbox,
  sendFeedback,
} from "@rat-stack/core/feedback";
import { SuggestionsOffline } from "@rat-stack/core/suggest";
import type { QueuedSuggestion } from "@rat-stack/core/suggest";
import { DateTime, Effect, Layer, Option, Redacted } from "effect";
import { HttpRouter } from "effect/http";

import { catalogSuggestionQueue } from "../src/catalog-queue.ts";
import type { ServiceFetcher } from "../src/catalog-queue.ts";
import { operatorTokenLayer } from "../src/OperatorToken.ts";
import { catalogOptions } from "../src/site.ts";

const token = "synthetic-catalog-token-that-must-not-leak";

const catalogRoutes = Layer.unwrap(
  Effect.gen(function* hostCatalog() {
    const api = yield* OperatorApi;

    return HttpRouter.add("*", "/*", api.fetch);
  })
).pipe(
  Layer.provide(
    operatorTokenLayer(Option.some(Redacted.make(token))).pipe(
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

      const { suggestions } = catalogOptions({
        CATALOG: catalog,
        CATALOG_OPERATOR_TOKEN: token,
      });

      const { queue } = suggestions;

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

it.effect("both ports require a service and a non-empty token", () =>
  Effect.gen(function* missingBindings() {
    const catalog = yield* catalogService;

    for (const environment of [
      { CATALOG: catalog },
      { CATALOG: catalog, CATALOG_OPERATOR_TOKEN: "" },
      { CATALOG_OPERATOR_TOKEN: token },
      { CATALOG: {}, CATALOG_OPERATOR_TOKEN: token },
    ]) {
      expect(catalogOptions(environment)).toMatchObject({
        suggestions: { queue: { available: false } },
        agentFeedback: { inbox: { available: false } },
      });
    }
  }).pipe(Effect.scoped)
);

it.effect(
  "feedback merges through the private API and distinguishes refusal from a lost answer",
  () =>
    Effect.gen(function* reportThroughCatalog() {
      const catalog = yield* catalogService;

      const report = {
        actual: "Missing route.",
        expected: "A route.",
        kind: "bug",
        subject: "search",
      } as const;

      const send = (service: ServiceFetcher, secret: string) => {
        const { agentFeedback } = catalogOptions({
          CATALOG: service,
          CATALOG_OPERATOR_TOKEN: secret,
        });

        return sendFeedback.handler(report).pipe(
          Effect.provideService(FeedbackGate, {
            allow: () => Effect.succeed("allowed"),
          }),
          Effect.provideService(FeedbackInbox, agentFeedback.inbox)
        );
      };

      expect((yield* send(catalog, token)).outcome).toBe("new");
      expect((yield* send(catalog, token)).outcome).toBe("merged");

      const refused = yield* Effect.flip(
        send(catalog, "synthetic-wrong-token")
      );

      expect(refused._tag).toBe("FeedbackOffline");

      const lost = yield* Effect.flip(
        send(
          { fetch: () => Promise.reject(new Error(`refused ${token}`)) },
          token
        )
      );

      expect(lost._tag).toBe("FeedbackUnconfirmed");
      expect(JSON.stringify([lost, refused])).not.toContain(token);
    }).pipe(Effect.scoped)
);
