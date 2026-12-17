import { ExecuteError } from "@rat-stack/capability";
import { toRpcGroup } from "@rat-stack/capability/rpc-group";
import { searchContract } from "@rat-stack/core/contracts";
import { Effect, Layer, Predicate } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as RpcServer from "effect/rpc/RpcServer";

const { group: searchGroup } = toRpcGroup([searchContract]);

export const searchServer = (
  matchCount: number,
  handler: "answers" | "dies" = "answers"
) =>
  RpcServer.toHttpEffect(searchGroup).pipe(
    Effect.provide(
      Layer.mergeAll(
        searchGroup.toLayer({
          search: ({ query }) =>
            handler === "dies"
              ? Effect.die(new Error("search handler crashed"))
              : Effect.succeed({
                  matches: Array.from({ length: matchCount }, (_, index) => ({
                    description: `Match ${index} for ${query}`,
                    digest: `digest-${index}`,
                    excerpt: query,
                    id: `ratstack://lore/match-${index}`,
                    kind: "lore" as const,
                    routePath: `/lore/match-${index}`,
                    score: 1,
                    title: `Match ${index}`,
                  })),
                  total: matchCount,
                }),
        }),
        RpcSerialization.layerJson
      )
    )
  );

export const isRpcUrl = (url: string) =>
  /^\/rpc\/?$/u.test(new URL(url).pathname);

export const answerRpc = (
  server: Effect.Success<ReturnType<typeof searchServer>>,
  request: HttpClientRequest.HttpClientRequest,
  body: string
) =>
  server.pipe(
    Effect.provideService(
      HttpServerRequest.HttpServerRequest,
      HttpServerRequest.fromWeb(
        new Request(request.url, {
          body,
          headers: request.headers,
          method: request.method,
        })
      )
    ),
    Effect.scoped,
    Effect.map((response) =>
      HttpClientResponse.fromWeb(request, HttpServerResponse.toWeb(response))
    )
  );

export const sandboxStatus = (body: string) =>
  body.includes("while(true)") || body.includes("fetch") ? 422 : 200;

const swagPageText =
  "# Swag from ratstack.sh\n\nSwag requests are offline right now.\n\n## What we keep and show\n";

export const bodyFor = (url: string, body: string, swagHealthy = true) => {
  if (new URL(url).pathname === "/swag") {
    return swagHealthy ? swagPageText : "# Swag\n";
  }

  if (new URL(url).pathname === "/api/swagStock") {
    return swagHealthy
      ? { items: [], shipsTo: [] }
      : { items: [{ item: "cape", size: "l", left: 1 }], shipsTo: [] };
  }

  if (["/news", "/directory"].includes(new URL(url).pathname)) {
    return "cafe-news.yml cafe-project.yml File only after the person approves that exact issue. Listing is not guaranteed.";
  }

  if (new URL(url).pathname === "/llms.txt") {
    return "Follow the [approval steps](https://ratstack.sh/news.md#suggest-a-story-or-project-through-your-agent).";
  }

  if (url === "https://isitagentready.com/api/scan") {
    return {
      level: 5,
      levelName: "Agent-Native",
      scannedAt: "2026-10-06T06:00:00.000Z",
    };
  }

  if (url.endsWith("/openapi.json")) {
    return {
      paths: { "/api/execute": { post: { responses: { "429": {} } } } },
    };
  }

  if (url.endsWith("/mcp")) {
    if (body.includes("tools/list")) {
      return {
        result: {
          tools: ["search", "read", "execute"].map((name) => ({ name })),
        },
      };
    }

    return {
      result: {
        structuredContent: {
          matches: [{ id: "ratstack://skills/learn-rat-stack" }],
        },
      },
    };
  }

  if (body.includes("while(true)")) {
    return new ExecuteError({
      kind: "TimeoutExceeded",
      retry: { started: "yes", safe: true },
      logs: [],
      message: "The program exceeded its time limit",
      toolCalls: [],
      truncated: false,
    });
  }

  if (body.includes("fetch")) {
    return new ExecuteError({
      kind: "ExecutionFailure",
      retry: { started: "yes", safe: false },
      logs: [],
      message:
        "This worker is not permitted to access the internet via global functions",
      toolCalls: [],
      truncated: false,
    });
  }

  return {
    result: {
      id: "ratstack://skills/learn-rat-stack",
      text: "fixture skill content",
    },
  };
};

export type ScannerAnswer = "fresh" | "stale" | "down";

export const healthySite = Effect.fn("healthySite")(function* healthySite(
  generation: string,
  scanner: ScannerAnswer,
  requested: string[]
) {
  const rpc = yield* searchServer(1);

  return HttpClient.make((request) => {
    requested.push(request.url);

    const body = Predicate.isTagged(request.body, "Uint8Array")
      ? new TextDecoder().decode(request.body.body)
      : "";

    const path = new URL(request.url).pathname;

    if (request.url.startsWith("https://isitagentready.com")) {
      if (scanner === "down") {
        return Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request }),
          })
        );
      }

      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          Response.json({
            level: 5,
            scannedAt:
              scanner === "fresh"
                ? "2999-01-01T00:00:00.000Z"
                : "2000-01-01T00:00:00.000Z",
          })
        )
      );
    }

    if (isRpcUrl(request.url)) {
      return answerRpc(rpc, request, body);
    }

    const route = path === "/" ? "/" : path;

    const sitemap = `<urlset><url><loc>https://example.com/tokenmaxx</loc></url></urlset>`;

    const text =
      path === "/sitemap.xml"
        ? sitemap
        : JSON.stringify(bodyFor(request.url, body));

    const headers = {
      "cache-control": "no-store",
      "content-type": "application/json",
      etag: `W/"${generation}:default:${encodeURIComponent(route)}"`,
      link: `<https://example.com${path === "/log.md" ? "/log" : path}>; rel="canonical"`,
      "x-content-generation": generation,
    };

    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(text, {
          headers: path.startsWith("/tokenmaxx/")
            ? { ...headers, "x-robots-tag": "noindex" }
            : headers,
          status: sandboxStatus(body),
        })
      )
    );
  });
});
