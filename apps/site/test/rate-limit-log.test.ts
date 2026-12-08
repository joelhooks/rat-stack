import { expect, it } from "@effect/vitest";
import { Effect, Logger, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import { rateLimitResponse } from "../src/app.js";

const Name = Schema.Literals([
  "API_PER_IP",
  "EXECUTE_GLOBAL",
  "EXECUTE_PER_IP",
  "INTEREST_PER_IP",
]);

const Surface = Schema.Literals(["http", "mcp-tool", "mcp-other"]);

it.effect.prop(
  "every rate-limit refusal logs one countable warning naming the limit and surface, never the caller",
  {
    name: Arbitrary.schema(Name),
    surface: Arbitrary.schema(Surface),
  },
  ({ name, surface }) =>
    Effect.gen(function* refusalLog() {
      const logs: unknown[] = [];

      const request = HttpServerRequest.fromWeb(
        new Request(
          surface === "http"
            ? "https://ratstack.sh/api/search"
            : "https://ratstack.sh/mcp",
          {
            body: JSON.stringify({
              id: 7,
              jsonrpc: "2.0",
              method: "tools/call",
            }),
            headers: {
              "cf-connecting-ip": "203.0.113.99",
              "content-type": "application/json",
            },
            method: "POST",
          }
        )
      );

      const response = yield* rateLimitResponse(
        request,
        name,
        surface === "mcp-tool"
      ).pipe(
        Effect.provide(
          Logger.layer([Logger.make(({ message }) => logs.push(message))])
        )
      );

      expect(response.status).toBe(surface === "http" ? 429 : 200);
      expect(logs).toEqual([
        [
          "rate limit refused",
          { limit: name, surface: surface === "http" ? "http" : "mcp" },
        ],
      ]);
      expect(JSON.stringify(logs)).not.toContain("203.0.113.99");
    })
);
