import { expect, it } from "@effect/vitest";
import { ExecuteError } from "@rat-stack/capability";
import { gateOutcome } from "@rat-stack/check-harness";
import { Effect, Predicate, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  contentVersionRetryDefaults,
  postDeployChecks,
  rpcSearchCheck,
} from "../src/checks.js";
import {
  answerRpc,
  bodyFor,
  isRpcUrl,
  sandboxStatus,
  searchServer,
} from "./fixtures/site-fake.js";

const markdownCanonicalHeader = (path: string, absolute: boolean) =>
  `<${absolute ? "https://example.com" : ""}${path === "/log.md" ? "/log" : path}>; rel="canonical"`;

it.effect.prop(
  "health requires valid protocols, matching content, workshop indexing, and submission instructions",
  {
    broken: Schema.Boolean,
    guideComplete: Schema.Boolean,
    markdownCanonical: Schema.Boolean,
    matchesGeneration: Schema.Boolean,
    pageIndexable: Schema.Boolean,
    sitemapChildrenExcluded: Schema.Boolean,
    sitemapListed: Schema.Boolean,
    subpathsNoindex: Schema.Boolean,
    swagHealthy: Schema.Boolean,
  },
  ({
    broken,
    guideComplete,
    matchesGeneration,
    pageIndexable,
    sitemapListed,
    sitemapChildrenExcluded,
    markdownCanonical,
    subpathsNoindex,
    swagHealthy,
  }) =>
    Effect.gen(function* test() {
      const requests: string[] = [];
      const rpc = yield* searchServer(1);

      const client = HttpClient.make((request) => {
        requests.push(request.url);
        let body = "";

        if (Predicate.isTagged(request.body, "Uint8Array")) {
          body = new TextDecoder().decode(request.body.body);
        }

        if (isRpcUrl(request.url) && !broken) {
          return answerRpc(rpc, request, body);
        }

        const value =
          request.headers.accept === "text/markdown" && !guideComplete
            ? "No submission instructions"
            : bodyFor(request.url, body, swagHealthy);

        const path = new URL(request.url).pathname;
        const workshop = path === "/tokenmaxx";
        const sitemap = path === "/sitemap.xml";
        const transaction = path.startsWith("/tokenmaxx/");

        const headers = new Headers({
          "cache-control": "no-store",
          "content-type": "application/json",
          etag: `W/"${matchesGeneration ? "test-generation" : "old-generation"}:default:${encodeURIComponent(path)}"`,
          link: markdownCanonicalHeader(path, markdownCanonical),
          "x-content-generation": matchesGeneration
            ? "test-generation"
            : "old-generation",
        });

        if ((workshop && !pageIndexable) || (transaction && subpathsNoindex)) {
          headers.set("x-robots-tag", "noindex");
        }

        const sitemapBody = [
          "<urlset>",
          ...(sitemapListed
            ? ["<url><loc>https://example.com/tokenmaxx</loc></url>"]
            : []),
          ...(sitemapChildrenExcluded
            ? []
            : ["<url><loc>https://example.com/tokenmaxx/prep</loc></url>"]),
          "</urlset>",
        ].join("");

        const response =
          workshop || sitemap
            ? new Response(sitemap ? sitemapBody : "Workshop", {
                headers,
                status: broken ? 503 : 200,
              })
            : Response.json(broken ? {} : value, {
                headers,
                status: broken ? 503 : sandboxStatus(body),
              });

        return Effect.succeed(HttpClientResponse.fromWeb(request, response));
      });

      const results = yield* postDeployChecks(
        "https://example.com",
        "test-generation",
        0,
        { contentRetry: { ...contentVersionRetryDefaults, deadlineMs: 0 } }
      ).pipe(Effect.provideService(HttpClient.HttpClient, client));

      expect(results.every((result) => gateOutcome(result) === "pass")).toBe(
        [
          !broken,
          guideComplete,
          matchesGeneration,
          pageIndexable,
          sitemapListed,
          sitemapChildrenExcluded,
          markdownCanonical,
          subpathsNoindex,
          swagHealthy,
        ].every(Boolean)
      );
      expect(
        results
          .filter((result) => result.check.startsWith("swag-"))
          .map(gateOutcome)
      ).toStrictEqual(
        Array.from({ length: 2 }, () =>
          !broken && swagHealthy ? "pass" : "fail"
        )
      );
      expect(
        results
          .filter((result) => result.check === "markdown-canonicals")
          .map(gateOutcome)
      ).toStrictEqual([!broken && markdownCanonical ? "pass" : "fail"]);
      expect(
        results
          .filter((result) => result.check === "tokenmaxx-sitemap")
          .map(gateOutcome)
      ).toStrictEqual([
        !broken && sitemapListed && sitemapChildrenExcluded ? "pass" : "fail",
      ]);
      expect(requests).toHaveLength(broken ? 34 : 33);
      expect(results).toHaveLength(30);
    }).pipe(Effect.scoped),
  { arbitrary: { runs: 50 } }
);

it.effect.prop(
  "sandbox health requires HTTP 422, a complete typed failure, matching kind, and refused fetch; a received but malformed answer is measured failed",
  {
    completeFailure: Schema.Boolean,
    networkKind: Schema.Literals(["ExecutionFailure", "TimeoutExceeded"]),
    refusedFetch: Schema.Boolean,
    status: Schema.Literals([200, 422, 500]),
    timeoutKind: Schema.Literals(["TimeoutExceeded", "ExecutionFailure"]),
  },
  ({ status, completeFailure, timeoutKind, networkKind, refusedFetch }) =>
    Effect.gen(function* qualifiesSandboxDiagnostics() {
      const rpc = yield* searchServer(1);

      const client = HttpClient.make((request) => {
        const body = Predicate.isTagged(request.body, "Uint8Array")
          ? new TextDecoder().decode(request.body.body)
          : "";

        if (isRpcUrl(request.url)) {
          return answerRpc(rpc, request, body);
        }

        const timeout = body.includes("while(true)");
        const network = body.includes("fetch");
        const sandbox = timeout || network;

        const failure = new ExecuteError({
          kind: timeout ? timeoutKind : networkKind,
          logs: [],
          message:
            network && refusedFetch
              ? "This worker is not permitted to access the internet"
              : "Unrelated execution failure",
          toolCalls: [],
          truncated: false,
        });

        const document = completeFailure
          ? failure
          : { kind: failure.kind, message: failure.message };

        const value = sandbox ? document : bodyFor(request.url, body);

        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json(value, {
              headers: { etag: 'W/"test-generation:default:route"' },
              status: sandbox ? status : 200,
            })
          )
        );
      });

      const results = yield* postDeployChecks(
        "https://example.com",
        "test-generation",
        0,
        { contentRetry: { ...contentVersionRetryDefaults, deadlineMs: 0 } }
      ).pipe(Effect.provideService(HttpClient.HttpClient, client));

      const timeout = results.find((row) => row.check === "sandbox-timeout");

      const network = results.find(
        (row) => row.check === "sandbox-network-refused"
      );

      if (completeFailure) {
        expect(timeout?.outcome).toBe(
          status === 422 && timeoutKind === "TimeoutExceeded"
            ? "passed"
            : "failed"
        );
        expect(network?.outcome).toBe(
          status === 422 && networkKind === "ExecutionFailure" && refusedFetch
            ? "passed"
            : "failed"
        );
      } else {
        expect(timeout?.outcome).toBe("failed");
        expect(network?.outcome).toBe("failed");
      }
    }).pipe(Effect.scoped),
  { arbitrary: { runs: 100 } }
);

it.effect.prop(
  "browser search is healthy only when POST /rpc answers 200 with a match",
  {
    matchCount: Schema.Int.check(Schema.isBetween({ maximum: 3, minimum: 0 })),
    status: Schema.Literals([200, 404, 503]),
  },
  ({ matchCount, status }) =>
    Effect.gen(function* qualifiesBrowserSearch() {
      const rpc = yield* searchServer(matchCount);
      const seen: string[] = [];

      const client = HttpClient.make((request) => {
        seen.push(
          `${request.method} ${isRpcUrl(request.url) ? "rpc" : request.url}`
        );

        const body = Predicate.isTagged(request.body, "Uint8Array")
          ? new TextDecoder().decode(request.body.body)
          : "";

        return status === 200
          ? answerRpc(rpc, request, body)
          : Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response("Not found", { status })
              )
            );
      });

      const verdict = yield* rpcSearchCheck("https://example.com").pipe(
        Effect.provideService(HttpClient.HttpClient, client)
      );

      expect(seen).toStrictEqual(["POST rpc"]);
      expect(gateOutcome(verdict) === "pass").toBe(
        status === 200 && matchCount > 0
      );
    }).pipe(Effect.scoped),
  { arbitrary: { runs: 50 } }
);

const firstPartyRoutes = {
  "/api/execute": [
    "execute-round-trip",
    "sandbox-network-refused",
    "sandbox-timeout",
  ],
  "/mcp": ["mcp-tools-list", "mcp-search"],
  "/openapi.json": ["execute-429-document"],
  "/rpc": ["rpc-search"],
} as const;

const Answer = Schema.Literals([
  "healthy",
  "server-error",
  "cloudflare-1101",
  "malformed",
  "unreachable",
]);

it.effect.prop(
  "a first-party answer that arrives broken is measured failed; only a request that never got an answer holds",
  {
    answer: Answer,
    route: Schema.Literals(["/api/execute", "/mcp", "/openapi.json", "/rpc"]),
    thirdParty: Schema.Literals(["include", "exclude"]),
  },
  ({ answer, route, thirdParty }) =>
    Effect.gen(function* firstPartyFailures() {
      const rpc = yield* searchServer(1);
      const scanned: string[] = [];

      const client = HttpClient.make((request) => {
        const body = Predicate.isTagged(request.body, "Uint8Array")
          ? new TextDecoder().decode(request.body.body)
          : "";

        const path = new URL(request.url).pathname;

        if (request.url.startsWith("https://isitagentready.com")) {
          scanned.push(request.url);
        }

        const target = isRpcUrl(request.url) ? "/rpc" : path;

        if (target === route && answer !== "healthy") {
          if (answer === "unreachable") {
            return Effect.fail(
              new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({ request }),
              })
            );
          }

          const broken = {
            "cloudflare-1101": new Response("error code: 1101", {
              headers: { "content-type": "text/html" },
              status: 500,
            }),
            malformed: new Response('{"unexpected":true}', {
              headers: { "content-type": "application/json" },
              status: route === "/api/execute" ? sandboxStatus(body) : 200,
            }),
            "server-error": Response.json(
              { error: "Internal Server Error" },
              { status: 503 }
            ),
          }[answer];

          return Effect.succeed(HttpClientResponse.fromWeb(request, broken));
        }

        if (isRpcUrl(request.url)) {
          return answerRpc(rpc, request, body);
        }

        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json(bodyFor(request.url, body), {
              headers: { etag: 'W/"test-generation:default:route"' },
              status: sandboxStatus(body),
            })
          )
        );
      });

      const results = yield* postDeployChecks(
        "https://example.com",
        "test-generation",
        0,
        {
          contentRetry: { ...contentVersionRetryDefaults, deadlineMs: 0 },
          thirdParty,
        }
      ).pipe(Effect.provideService(HttpClient.HttpClient, client));

      const outcomes = firstPartyRoutes[route].map(
        (check) => results.find((row) => row.check === check)?.outcome
      );

      const expected = {
        "cloudflare-1101": "failed",
        healthy: "passed",
        malformed: "failed",
        "server-error": "failed",
        unreachable: "errored",
      }[answer];

      expect(outcomes).toStrictEqual(
        firstPartyRoutes[route].map(() => expected)
      );

      expect(scanned.length > 0).toBe(thirdParty === "include");
      expect(results.some((row) => row.check === "agent-readiness")).toBe(
        thirdParty === "include"
      );
    }).pipe(Effect.scoped),
  { arbitrary: { runs: 100 } }
);
