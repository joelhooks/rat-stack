import { expect, it } from "@effect/vitest";
import { IntakeTicket } from "@rat-stack/core/intake";
import { Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";

import { mischiefRoutes } from "../../src/app.js";
import { catalogOptions, catalogWorkerEntry } from "../../src/catalog.js";
import { TestSandbox } from "../test-sandbox.js";

it.effect(
  "stale Catalog bindings cannot issue tickets or accept anonymous writes after removal",
  () =>
    Effect.gen(function* removedCatalog() {
      expect(catalogWorkerEntry).toBeUndefined();
      const calls: Request[] = [];
      const services = yield* Layer.build(IntakeTicket.testLayer);

      const router = mischiefRoutes({
        ...catalogOptions({
          CATALOG: {
            fetch: (request: Request) => {
              calls.push(request);

              return Promise.resolve(new Response(null, { status: 503 }));
            },
          },
          CATALOG_OPERATOR_TOKEN: "synthetic-stale-token",
        }),
        rateLimits: { limit: () => Effect.succeed(true) },
      }).pipe(
        Layer.provide(
          Layer.mergeAll(Layer.succeedContext(services), TestSandbox)
        )
      );

      const { handler, dispose } = HttpRouter.toWebHandler(router);
      yield* Effect.addFinalizer(() => Effect.promise(dispose));

      const call = (path: string, init?: RequestInit) =>
        Effect.promise(() =>
          handler(new Request(`https://ratstack.sh${path}`, init), services)
        );

      const page = yield* call("/suggest");
      expect(yield* Effect.promise(() => page.text())).toContain(
        "Suggestions are offline"
      );

      for (const [tool, input, failure] of [
        [
          "suggestNews",
          {
            reason: "Release",
            sources: ["https://example.com/release"],
            ticket: "old-ticket",
          },
          "SuggestionsOffline",
        ],
        [
          "send_feedback",
          {
            actual: "No route.",
            expected: "A route.",
            kind: "bug",
            subject: "search",
          },
          "FeedbackOffline",
        ],
      ] as const) {
        const response = yield* call(`/api/${tool}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "cf-connecting-ip": "203.0.113.41",
          },
          body: JSON.stringify(input),
        });

        expect(response.status).toBeGreaterThanOrEqual(400);
        expect(yield* Effect.promise(() => response.text())).toContain(failure);
      }

      expect(calls).toEqual([]);
      expect((yield* call("/robots.txt")).status).toBe(200);
    }).pipe(Effect.scoped)
);
