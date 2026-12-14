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
import {
  FEEDBACK_RECEIVED,
  sendFeedbackContract,
} from "@rat-stack/core/feedback";
import { IntakeTicket } from "@rat-stack/core/intake";
import { Effect, Layer, Redacted, Schema } from "effect";
import { HttpRouter } from "effect/http";

import { catalogFeedbackInbox } from "../src/agent-feedback/catalog-inbox.js";
import { mischiefRoutes } from "../src/app.js";
import type { MischiefRouteOptions } from "../src/app.js";
import { TestSandbox } from "./test-sandbox.js";

const token = "synthetic-catalog-token-that-must-not-leak";

const metadata = {
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "FeedbackTest", version: "1" },
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
};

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

  return { fetch: respond };
});

const serve = Effect.fnUntraced(function* serve(options: MischiefRouteOptions) {
  const services = yield* Layer.build(IntakeTicket.testLayer);

  const router = mischiefRoutes(options).pipe(
    Layer.provide(Layer.mergeAll(Layer.succeedContext(services), TestSandbox))
  );

  const { dispose, handler } = HttpRouter.toWebHandler(router);

  yield* Effect.addFinalizer(() => Effect.promise(dispose));

  return (request: Request) =>
    Effect.promise(() => handler(request, services)).pipe(
      Effect.flatMap((response) =>
        Effect.promise(() => response.text()).pipe(
          Effect.map((body) => ({ body, status: response.status }))
        )
      )
    );
});

const post = (
  url: string,
  body: Schema.Json,
  headers: Record<string, string> = {}
) =>
  new Request(url, {
    body: JSON.stringify(body),
    headers: {
      "cf-connecting-ip": "203.0.113.41",
      "content-type": "application/json",
      ...headers,
    },
    method: "POST",
  });

const report = {
  actual: "The result listed pages without routes.",
  expected: "Each result names its route.",
  kind: "bug",
  subject: "search",
};

it.effect(
  "HTTP and MCP feedback pass the rate gate and merge in the catalog inbox",
  () =>
    Effect.gen(function* feedbackThroughProjections() {
      const catalog = yield* catalogService;
      const gateKeys: string[] = [];

      const send = yield* serve({
        agentFeedback: {
          inbox: catalogFeedbackInbox(catalog, Redacted.make(token)),
        },
        rateLimits: {
          limit: (name, key) =>
            Effect.sync(() => {
              if (name === "INTEREST_PER_IP") {
                gateKeys.push(key);
              }

              return true;
            }),
        },
      });

      const http = yield* send(
        post("https://ratstack.sh/api/send_feedback", report)
      );

      expect(http.status).toBe(200);

      const receipt = yield* Schema.decodeEffect(
        Schema.fromJsonString(sendFeedbackContract.output)
      )(http.body);

      expect(receipt).toMatchObject({
        message: FEEDBACK_RECEIVED,
        outcome: "new",
      });

      const mcp = yield* send(
        post(
          "https://ratstack.sh/mcp",
          {
            id: "feedback",
            jsonrpc: "2.0",
            method: "tools/call",
            params: {
              _meta: metadata,
              arguments: { ...report, agent: "codex" },
              name: "send_feedback",
            },
          },
          {
            accept: "application/json, text/event-stream",
            "MCP-Protocol-Version": "2026-07-28",
            "Mcp-Method": "tools/call",
            "Mcp-Name": "send_feedback",
          }
        )
      );

      expect(mcp.status).toBe(200);
      expect(mcp.body).toContain(receipt.id);
      expect(mcp.body).toContain("merged");
      expect(gateKeys).toEqual([
        "feedback:203.0.113.41",
        "feedback:203.0.113.41",
      ]);
    }).pipe(Effect.scoped)
);

it.effect(
  "without a catalog or a limiter the tool is offline, a refused token is offline, an unanswered write is unconfirmed, and no token leaks",
  () =>
    Effect.gen(function* offlineInbox() {
      const unconfigured = yield* serve({
        rateLimits: { limit: () => Effect.succeed(true) },
      });

      const offline = yield* unconfigured(
        post("https://ratstack.sh/api/send_feedback", report)
      );

      expect(offline.status).toBeGreaterThanOrEqual(400);
      expect(offline.body).toContain("FeedbackOffline");

      const unreachable = yield* serve({
        agentFeedback: {
          inbox: catalogFeedbackInbox(
            { fetch: () => Promise.reject(new Error(`refused ${token}`)) },
            Redacted.make(token)
          ),
        },
        rateLimits: { limit: () => Effect.succeed(true) },
      });

      const failed = yield* unreachable(
        post("https://ratstack.sh/api/send_feedback", report)
      );

      expect(failed.body).toContain("FeedbackUnconfirmed");
      expect(failed.body).not.toContain(token);

      const catalog = yield* catalogService;

      const wrongToken = yield* serve({
        agentFeedback: {
          inbox: catalogFeedbackInbox(
            catalog,
            Redacted.make("synthetic-wrong-token")
          ),
        },
        rateLimits: { limit: () => Effect.succeed(true) },
      });

      const refused = yield* wrongToken(
        post("https://ratstack.sh/api/send_feedback", report)
      );

      expect(refused.body).toContain("FeedbackOffline");

      const limiterDown = yield* serve({
        agentFeedback: {
          inbox: {
            available: true,
            record: () =>
              Effect.die("an unavailable limiter must stop recording"),
          },
        },
        rateLimits: {
          limit: (name) =>
            name === "INTEREST_PER_IP"
              ? Effect.die("limiter binding rejected")
              : Effect.succeed(true),
        },
      });

      const gated = yield* limiterDown(
        post("https://ratstack.sh/api/send_feedback", report)
      );

      expect(gated.status).toBeGreaterThanOrEqual(400);
      expect(gated.body).toContain("FeedbackOffline");
    }).pipe(Effect.scoped)
);
