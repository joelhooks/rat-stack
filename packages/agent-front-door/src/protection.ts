import {
  inspectMcpRequest,
  legacySessionOf,
  MODERN_MCP_VERSION,
  routeLegacyMcp,
} from "@rat-stack/capability/legacy-mcp";
import type {
  LegacyMcpRouter,
  JsonRpcEnvelope,
} from "@rat-stack/capability/legacy-mcp";
import { webCryptoLayer } from "@rat-stack/core/web-crypto";
import { Effect } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import type { AgentLimitName as RateLimitName } from "./cloudflare.js";

interface RateLimits {
  readonly limit: (name: RateLimitName, key: string) => Effect.Effect<boolean>;
}

const exceededMessage = (name: RateLimitName) =>
  `${name} rate limit exceeded; retry after 60 seconds.`;

export const rateLimitResponse = (
  request: HttpServerRequest.HttpServerRequest,
  name: RateLimitName,
  mcpToolCall: boolean
) => {
  const message = exceededMessage(name);

  const surface = request.url.startsWith("/mcp") ? "mcp" : "http";

  const refused = Effect.logWarning("rate limit refused", {
    limit: name,
    surface,
  });

  if (surface === "http") {
    return refused.pipe(
      Effect.as(
        HttpServerResponse.text(message, {
          headers: { "retry-after": "60" },
          status: 429,
        })
      )
    );
  }

  return refused.pipe(
    Effect.andThen(inspectMcpRequest(request)),
    Effect.map((envelope) =>
      HttpServerResponse.jsonUnsafe(
        mcpToolCall
          ? {
              id: envelope?.id ?? null,
              jsonrpc: "2.0",
              result: {
                content: [{ text: message, type: "text" }],
                isError: true,
              },
            }
          : {
              error: { code: -32_000, message },
              id: envelope?.id ?? null,
              jsonrpc: "2.0",
            },
        { headers: { "retry-after": "60" } }
      )
    )
  );
};

interface McpRequestRouting {
  readonly envelope: typeof JsonRpcEnvelope.Type | null;
  readonly isApi: boolean;
  readonly isExecute: boolean;
  readonly isMcp: boolean;
  readonly mcpToolCall: boolean;
  readonly modernMcp: boolean;
}

const routingOf = Effect.fnUntraced(function* routingOf(
  request: HttpServerRequest.HttpServerRequest
) {
  const path = new URL(request.url, "https://localhost").pathname;
  const isMcp = path === "/mcp";

  const modernMcp =
    request.headers["mcp-protocol-version"] === MODERN_MCP_VERSION;

  const envelope =
    isMcp && !modernMcp && request.method === "POST"
      ? yield* inspectMcpRequest(request)
      : null;

  const mcpMethod = request.headers["mcp-method"] ?? envelope?.method;
  const mcpToolName = request.headers["mcp-name"] ?? envelope?.params?.name;
  const mcpToolCall = isMcp && mcpMethod === "tools/call";

  return {
    envelope,
    isApi: path === "/api" || path.startsWith("/api/"),
    isExecute:
      path === "/api/execute" || (mcpToolCall && mcpToolName === "execute"),
    isMcp,
    mcpToolCall,
    modernMcp,
  } satisfies McpRequestRouting;
});

const firstExceededLimit = Effect.fn("firstExceededLimit")(
  function* firstExceededLimit(
    rateLimits: RateLimits,
    request: HttpServerRequest.HttpServerRequest,
    routing: McpRequestRouting
  ) {
    const clientIp = request.headers["cf-connecting-ip"] ?? "unknown";

    const checks: readonly (readonly [RateLimitName, string])[] = [
      ["API_PER_IP", clientIp],
      ...(routing.isExecute
        ? ([
            ["EXECUTE_PER_IP", clientIp],
            ["EXECUTE_GLOBAL", "global"],
          ] as const)
        : []),
    ];

    for (const [name, key] of checks) {
      if (!(yield* rateLimits.limit(name, key))) {
        return name;
      }
    }

    return null;
  }
);

const needsVersionHelp = (
  request: HttpServerRequest.HttpServerRequest,
  routing: McpRequestRouting
) =>
  routing.isMcp &&
  (request.method === "GET" ||
    (request.method === "POST" &&
      request.headers["mcp-protocol-version"] === undefined &&
      routing.envelope?.method === "initialize"));

export const requestProtection = (
  options: {
    readonly legacyMcp?: LegacyMcpRouter | undefined;
    readonly rateLimits?: RateLimits | undefined;
  },
  versionHelp: (request: HttpServerRequest.HttpServerRequest) => string
) =>
  HttpRouter.middleware(
    (httpEffect) =>
      Effect.gen(function* protectRequest() {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const routing = yield* routingOf(request);

        if (
          (routing.isMcp || routing.isApi) &&
          options.rateLimits !== undefined
        ) {
          const exceeded = yield* firstExceededLimit(
            options.rateLimits,
            request,
            routing
          );

          if (exceeded !== null) {
            return yield* rateLimitResponse(
              request,
              exceeded,
              routing.mcpToolCall
            );
          }
        }

        const session =
          options.legacyMcp === undefined
            ? null
            : yield* legacySessionOf(request, routing).pipe(
                Effect.provide(webCryptoLayer)
              );

        if (session !== null && options.legacyMcp !== undefined) {
          return yield* routeLegacyMcp(
            options.legacyMcp,
            request,
            session,
            routing
          );
        }

        if (needsVersionHelp(request, routing)) {
          return HttpServerResponse.text(versionHelp(request), {
            contentType: "text/plain; charset=utf-8",
            status: request.method === "POST" ? 400 : 200,
          });
        }

        return yield* httpEffect;
      }),
    { global: true }
  );
