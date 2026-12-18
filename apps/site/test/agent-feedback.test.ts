import { expect, it } from "@effect/vitest";
import {
  FEEDBACK_RECEIVED,
  sendFeedbackContract,
} from "@rat-stack/core/feedback";
import { IntakeTicket } from "@rat-stack/core/intake";
import { Effect, Layer, Schema } from "effect";
import { HttpRouter } from "effect/http";

import { mischiefRoutes } from "../src/app.js";
import type { MischiefRouteOptions } from "../src/app.js";
import { TestSandbox } from "./test-sandbox.js";

const metadata = {
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "FeedbackTest", version: "1" },
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
};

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
  "HTTP and MCP feedback pass the rate gate and submit the same report id",
  () =>
    Effect.gen(function* feedbackThroughProjections() {
      const ids = new Set<string>();
      const gateKeys: string[] = [];

      const send = yield* serve({
        agentFeedback: {
          inbox: {
            available: true,
            record: ({ id }) =>
              Effect.sync(() => {
                const outcome = ids.has(id) ? "merged" : "new";
                ids.add(id);

                return { outcome };
              }),
          },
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

it.effect("without an inbox or a limiter the tool is offline", () =>
  Effect.gen(function* offlineInbox() {
    const unconfigured = yield* serve({
      rateLimits: { limit: () => Effect.succeed(true) },
    });

    const offline = yield* unconfigured(
      post("https://ratstack.sh/api/send_feedback", report)
    );

    expect(offline.status).toBeGreaterThanOrEqual(400);
    expect(offline.body).toContain("FeedbackOffline");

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
