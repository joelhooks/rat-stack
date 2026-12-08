import { expect, it } from "@effect/vitest";
import { IntakeTicket } from "@rat-stack/core/intake";
import {
  SUGGESTION_REVIEW,
  SUGGESTIONS_OFFLINE,
  suggestNewsContract,
} from "@rat-stack/core/suggest";
import type { QueuedSuggestion } from "@rat-stack/core/suggest";
import { Effect, Layer, Option, Schema } from "effect";
import { HttpRouter } from "effect/http";

import { fenceMessage } from "../../../packages/core/test/fixtures/fence-message.ts";
import { mischiefRoutes } from "../src/app.js";
import type { MischiefRouteOptions } from "../src/app.js";
import { TestSandbox } from "./test-sandbox.js";

const metadata = {
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "SuggestTest", version: "1" },
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
};

const ticketFrom = (page: string) =>
  /ticket is: `(?<ticket>[^`]+)`/u.exec(page)?.groups?.ticket ?? "";

const serve = (options: MischiefRouteOptions) =>
  Effect.gen(function* serveRoutes() {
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
      "cf-connecting-ip": "203.0.113.40",
      "content-type": "application/json",
      ...headers,
    },
    method: "POST",
  });

it.effect(
  "HTTP and MCP suggestions take a page ticket, pass the rate gate and land in the queue",
  () =>
    Effect.gen(function* suggestThroughProjections() {
      const queued: QueuedSuggestion[] = [];
      const gateKeys: string[] = [];

      const send = yield* serve({
        rateLimits: {
          limit: (name, key) =>
            Effect.sync(() => {
              if (name === "INTEREST_PER_IP") {
                gateKeys.push(key);
              }

              return true;
            }),
        },
        suggestions: {
          probe: (source) => Effect.succeed(Option.some(source)),
          queue: {
            available: true,
            record: (suggestion) =>
              Effect.sync(() => {
                queued.push(suggestion);

                return { outcome: "new" as const };
              }),
          },
        },
      });

      const page = yield* send(new Request("https://ratstack.sh/suggest"));
      expect(page.status).toBe(200);
      const first = ticketFrom(page.body);
      expect(first).toBeDefined();

      const http = yield* send(
        post("https://ratstack.sh/api/suggestNews", {
          reason: "A release worth covering",
          sources: ["https://example.com/release?utm_source=agent"],
          ticket: first,
        })
      );

      expect(http.status).toBe(200);
      expect(
        yield* Schema.decodeEffect(
          Schema.fromJsonString(suggestNewsContract.output)
        )(http.body)
      ).toEqual({
        item: "https://example.com/release",
        message: SUGGESTION_REVIEW,
        outcome: "new",
      });

      const second = ticketFrom(
        (yield* send(new Request("https://ratstack.sh/suggest"))).body
      );

      const mcp = yield* send(
        post(
          "https://ratstack.sh/mcp",
          {
            id: "suggest",
            jsonrpc: "2.0",
            method: "tools/call",
            params: {
              _meta: metadata,
              arguments: {
                reason: "The pin moved",
                route: "/lore/effect",
                sources: ["https://effect.website/docs"],
                ticket: second,
              },
              name: "suggestLore",
            },
          },
          {
            accept: "application/json, text/event-stream",
            "MCP-Protocol-Version": "2026-07-28",
            "Mcp-Method": "tools/call",
            "Mcp-Name": "suggestLore",
          }
        )
      );

      expect(mcp.status).toBe(200);
      expect(mcp.body).toContain("https://ratstack.sh/lore/effect");
      expect(queued.map(({ item, kind }) => ({ item, kind }))).toEqual([
        { item: "https://example.com/release", kind: "news" },
        { item: "https://ratstack.sh/lore/effect", kind: "lore" },
      ]);
      expect(gateKeys).toEqual([
        "suggest:203.0.113.40",
        "suggest:203.0.113.40",
      ]);
    }).pipe(Effect.scoped)
);

it.effect(
  "input that fails the schema gets a fence-grammar refusal naming the rule and the field, and queues nothing",
  () =>
    Effect.gen(function* schemaRefusal() {
      const queued: QueuedSuggestion[] = [];

      const send = yield* serve({
        rateLimits: { limit: () => Effect.succeed(true) },
        suggestions: {
          probe: (source) => Effect.succeed(Option.some(source)),
          queue: {
            available: true,
            record: (suggestion) =>
              Effect.sync(() => {
                queued.push(suggestion);

                return { outcome: "new" as const };
              }),
          },
        },
      });

      const ticket = ticketFrom(
        (yield* send(new Request("https://ratstack.sh/suggest"))).body
      );

      const tailnet = yield* send(
        post("https://ratstack.sh/api/suggestNews", {
          reason: "A release worth covering",
          sources: ["https://box.example-tailnet.ts.net/"],
          ticket,
        })
      );

      const missing = yield* send(
        post("https://ratstack.sh/api/suggestNews", {
          sources: ["https://example.com/release"],
        })
      );

      expect(tailnet.status).toBe(400);
      expect(tailnet.body).toContain("private or tailnet name");
      expect(tailnet.body).toContain('["sources"][0]');
      expect(missing.status).toBe(400);
      expect(missing.body).toContain('["reason"]');

      for (const body of [tailnet.body, missing.body]) {
        expect(fenceMessage(body), body).toBeDefined();
      }

      expect(queued).toEqual([]);
    }).pipe(Effect.scoped)
);

it.effect(
  "without a configured queue the tool returns the named offline failure and the rest of the site still serves",
  () =>
    Effect.gen(function* offlineQueue() {
      const send = yield* serve({
        rateLimits: { limit: () => Effect.succeed(true) },
        suggestions: { probe: (source) => Effect.succeed(Option.some(source)) },
      });

      const page = yield* send(new Request("https://ratstack.sh/suggest"));

      expect(page.body).toContain("Suggestions are offline right now");
      expect(ticketFrom(page.body)).toBe("");

      const response = yield* send(
        post("https://ratstack.sh/api/suggestVideo", {
          reason: "A good talk",
          sources: ["https://videos.example.com/talk"],
          ticket: "any-ticket",
        })
      );

      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.body).toContain("SuggestionsOffline");
      expect(response.body).toContain(
        JSON.stringify(SUGGESTIONS_OFFLINE).slice(1, 40)
      );

      const llms = yield* send(new Request("https://ratstack.sh/robots.txt"));
      expect(llms.status).toBe(200);
    }).pipe(Effect.scoped)
);
