import { expect, it } from "@effect/vitest";
import { toToolkit } from "@rat-stack/capability/toolkit";
import type { WebMcpTool } from "@rat-stack/capability/web-mcp";
import {
  SUGGESTIONS_BUSY,
  SuggestionsBusy,
  suggestionCapabilities,
} from "@rat-stack/core/suggest";
import { Effect, Layer, Schema } from "effect";
import { McpServer } from "effect/ai";
import { FetchHttpClient } from "effect/http";

import {
  makeMcpClient,
  serverLayer,
} from "../../../packages/capability/test/mcp-harness.js";
import {
  registerSuggestionTools,
  suggestionInvokers,
} from "../src/client/web-mcp-suggestions.js";

const projection = toToolkit(suggestionCapabilities);

const mcp = McpServer.toolkit(projection.toolkit).pipe(
  Layer.provide(projection.layer),
  Layer.provide(serverLayer)
);

it.effect(
  "registers the five suggestion tools as consequential writes with the schemas MCP advertises",
  () =>
    Effect.gen(function* compareSuggestionTools() {
      const registered = new Map<string, WebMcpTool>();
      const signal = yield* Effect.abortSignal;

      yield* registerSuggestionTools(
        {
          registerTool(tool) {
            registered.set(tool.name, tool);
          },
        },
        signal,
        "https://ratstack.sh"
      );

      const client = yield* makeMcpClient(mcp);
      const { tools } = yield* client["tools/list"]({});

      expect([...registered.keys()].toSorted()).toEqual([
        "suggestLore",
        "suggestNews",
        "suggestPerson",
        "suggestProject",
        "suggestVideo",
      ]);

      for (const tool of tools) {
        const local = registered.get(tool.name);

        expect(local?.inputSchema, tool.name).toEqual(tool.inputSchema);
        expect(local?.annotations.consequentialHint, tool.name).toBe(true);
        expect(local?.description, tool.name).toContain(
          "Nothing is published from this call"
        );
      }
    })
);

it.effect(
  "posts to the same-origin HTTP projection and returns the receipt or the named failure",
  () =>
    Effect.gen(function* postThroughHttp() {
      const requests: string[] = [];

      const respond = (status: number, body: Schema.Json) =>
        Effect.provideService(FetchHttpClient.Fetch, (input) => {
          requests.push(String(input instanceof Request ? input.url : input));

          return Promise.resolve(Response.json(body, { status }));
        });

      const input = {
        reason: "worth a look",
        sources: ["https://example.com/post"],
        ticket: "ticket",
      };

      const receipt = yield* suggestionInvokers("https://ratstack.sh")
        .suggestNews(input)
        .pipe(
          respond(200, {
            item: "https://example.com/post",
            message:
              "Thanks. A person reviews every suggestion before anything is published.",
            outcome: "new",
          })
        );

      expect(receipt.outcome).toBe("new");

      const busy = yield* Schema.encodeEffect(
        Schema.toCodecJson(SuggestionsBusy)
      )(new SuggestionsBusy({ message: SUGGESTIONS_BUSY }));

      const failure = yield* Effect.flip(
        suggestionInvokers("https://ratstack.sh")
          .suggestVideo(input)
          .pipe(respond(429, busy))
      );

      expect(failure).toBeInstanceOf(SuggestionsBusy);
      expect(requests).toEqual([
        "https://ratstack.sh/api/suggestNews",
        "https://ratstack.sh/api/suggestVideo",
      ]);
    })
);
