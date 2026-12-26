import { expect, it } from "@effect/vitest";
import { ExecuteError } from "@rat-stack/capability";
import { gateOutcome } from "@rat-stack/check-harness";
import { Clock, Effect, Predicate, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  contentVersionRetryDefaults,
  firstAttemptTimeoutMs,
  firstPartyClient,
  rateLimitBudget,
  postDeployChecks,
  protocolRetryDefaults,
  rateLimitWaitCapMs,
  rateLimitWaitMs,
  rpcSearchCheck,
} from "../src/checks.js";
import { runOnActorClock } from "./actor-clock.js";
import {
  answerRpc,
  bodyFor,
  healthySite,
  isRpcUrl,
  sandboxStatus,
  searchServer,
} from "./fixtures/site-fake.js";

const noRetry = { deadlineMs: 0, initialDelayMs: 0, maximumDelayMs: 0 };

it.effect.each([100, 3000])(
  "a steady 503 delayed by %i ms remains a measured response after retries",
  (delay) =>
    Effect.gen(function* steadyFailure() {
      const client = HttpClient.make((request) =>
        Effect.sleep(delay).pipe(
          Effect.as(
            HttpClientResponse.fromWeb(
              request,
              new Response(null, { status: 503 })
            )
          )
        )
      );

      const patient = firstPartyClient(
        client,
        protocolRetryDefaults,
        yield* rateLimitBudget("hold")
      );

      const response = yield* runOnActorClock(
        patient.get("https://example.com/healthz"),
        30_000
      );

      expect(response.status).toBe(503);
    })
);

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
        {
          contentRetry: { ...contentVersionRetryDefaults, deadlineMs: 0 },
          protocolRetry: noRetry,
        }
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
    networkMessage: Schema.Literals([
      "This worker is not permitted to access the internet via global functions",
      "fetch is not defined",
      "Unrelated execution failure",
      "fetch is not defined in a different program",
    ]),
    status: Schema.Literals([200, 422, 500]),
    timeoutKind: Schema.Literals(["TimeoutExceeded", "ExecutionFailure"]),
  },
  ({ status, completeFailure, timeoutKind, networkKind, networkMessage }) =>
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
          retry: {
            started: "yes",
            safe: timeout && timeoutKind === "TimeoutExceeded",
          },
          logs: [],
          message: network ? networkMessage : "Execution timed out",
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
        {
          contentRetry: { ...contentVersionRetryDefaults, deadlineMs: 0 },
          protocolRetry: noRetry,
        }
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
          status === 422 &&
            networkKind === "ExecutionFailure" &&
            (networkMessage ===
              "This worker is not permitted to access the internet via global functions" ||
              networkMessage === "fetch is not defined")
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

      const verdict = yield* rpcSearchCheck(
        "https://example.com",
        noRetry
      ).pipe(Effect.provideService(HttpClient.HttpClient, client));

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
          protocolRetry: noRetry,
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

const Transient = Schema.Literals([
  "ok",
  "bad-gateway",
  "unavailable",
  "worker-exception",
  "worker-exception-html",
  "rate-limited",
  "malformed",
  "unreachable",
]);

type TransientAnswer = typeof Transient.Type;

const transientTargets = {
  "/api/execute": "execute-round-trip",
  "/rpc": "rpc-search",
  "/sitemap.xml": "tokenmaxx-sitemap",
  "/swag": "swag-page",
  "/tokenmaxx/interest": "tokenmaxx-noindex:/tokenmaxx/interest",
} as const;

const RetryAfter = Schema.Literals(["absent", "", "0", "30", "120"]);

const expectedWaitMs = {
  "": 65_000,
  "0": 0,
  "120": 65_000,
  "30": 30_000,
  absent: 65_000,
} as const;

const retried = new Set<TransientAnswer>(["bad-gateway", "unavailable"]);

const transientModel = (
  history: readonly TransientAnswer[],
  rateLimit: "hold" | "wait-once"
) => {
  const answerAt = (index: number) => history[index] ?? "unavailable";

  const settle = (start: number) => {
    const tries = [1, 2, 3].find(
      (count) => count === 3 || !retried.has(answerAt(start + count - 1))
    );

    const next = start + (tries ?? 3);

    return { last: answerAt(next - 1), next };
  };

  const first = settle(0);

  const final =
    rateLimit === "wait-once" && first.last === "rate-limited"
      ? settle(first.next)
      : first;

  const outcome = {
    "bad-gateway": "failed",
    malformed: "failed",
    ok: "passed",
    "rate-limited": "errored",
    unavailable: "failed",
    unreachable: "errored",
    "worker-exception": "failed",
    "worker-exception-html": "failed",
  }[final.last];

  return {
    outcome,
    rateLimited: final.last === "rate-limited",
    tries: final.next,
    waitedAfter: final === first ? undefined : first.next,
  };
};

const transientResponse = (
  request: HttpClientRequest.HttpClientRequest,
  answer: TransientAnswer,
  retryAfter: typeof RetryAfter.Type,
  site: HttpClient.HttpClient
) => {
  if (answer === "ok") {
    return site.execute(request);
  }

  if (answer === "unreachable") {
    return Effect.fail(
      new HttpClientError.HttpClientError({
        reason: new HttpClientError.TransportError({ request }),
      })
    );
  }

  const response = {
    "bad-gateway": new Response("Bad gateway", { status: 502 }),
    malformed: Response.json({ unexpected: true }),
    "rate-limited": Response.json(
      { error: "slow down" },
      {
        headers: retryAfter === "absent" ? {} : { "retry-after": retryAfter },
        status: 429,
      }
    ),
    unavailable: new Response("Unavailable", { status: 503 }),
    "worker-exception": new Response("error code: 1101", { status: 500 }),
    "worker-exception-html": new Response(
      "<title>Worker threw exception | example.com | Cloudflare</title><h1>Error 1101</h1>",
      { headers: { "content-type": "text/html" }, status: 500 }
    ),
  }[answer];

  return Effect.succeed(HttpClientResponse.fromWeb(request, response));
};

it.effect.prop(
  "every first-party check retries a 5xx within the budget, holds a 429 or no answer, waits out a 429 once in qualification, and fails a Worker exception or malformed body at once",
  {
    history: Schema.Array(Transient).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(5)
    ),
    rateLimit: Schema.Literals(["hold", "wait-once"]),
    retryAfter: RetryAfter,
    target: Schema.Literals([
      "/api/execute",
      "/rpc",
      "/sitemap.xml",
      "/swag",
      "/tokenmaxx/interest",
    ]),
  },
  ({ history, rateLimit, retryAfter, target }) =>
    Effect.gen(function* transientAnswers() {
      const requested: string[] = [];
      const site = yield* healthySite("test-generation", "fresh", requested);
      const sentAt: number[] = [];

      const client = HttpClient.make((request) => {
        const body = Predicate.isTagged(request.body, "Uint8Array")
          ? new TextDecoder().decode(request.body.body)
          : "";

        const path = isRpcUrl(request.url)
          ? "/rpc"
          : new URL(request.url).pathname;

        const aimed =
          path === target &&
          (target !== "/api/execute" || body.includes("tools.search"));

        if (!aimed) {
          return site.execute(request);
        }

        return Clock.currentTimeMillis.pipe(
          Effect.flatMap((now) => {
            const answer = history[sentAt.length] ?? "unavailable";
            sentAt.push(now);

            return transientResponse(request, answer, retryAfter, site);
          })
        );
      });

      const results = yield* runOnActorClock(
        postDeployChecks("https://example.com", "test-generation", 0, {
          contentRetry: { ...contentVersionRetryDefaults, deadlineMs: 0 },
          rateLimit,
          thirdParty: "exclude",
        }).pipe(Effect.provideService(HttpClient.HttpClient, client)),
        90_000
      );

      const check = transientTargets[target];
      const verdict = results.find((row) => row.check === check);
      const expected = transientModel(history, rateLimit);

      expect(verdict?.outcome).toBe(expected.outcome);
      expect(sentAt).toHaveLength(expected.tries);
      expect(verdict?.reason === "first-party-rate-limited").toBe(
        expected.rateLimited
      );
      expect(
        results
          .filter((row) => row.check !== check)
          .every((row) => gateOutcome(row) === "pass")
      ).toBe(true);

      if (expected.waitedAfter !== undefined) {
        const waited =
          (sentAt[expected.waitedAfter] ?? 0) -
          (sentAt[expected.waitedAfter - 1] ?? 0);

        expect(waited).toBeGreaterThanOrEqual(expectedWaitMs[retryAfter]);
        expect(waited).toBeLessThan(expectedWaitMs[retryAfter] + 1000);
      }
    }).pipe(Effect.scoped),
  { arbitrary: { runs: 200 } }
);

const cutBody = () =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"result":'));
      controller.error(new Error("connection reset mid-body"));
    },
  });

it.effect.prop(
  "a body cut off mid-stream or a crashed client holds on every first-party check, while a wrong status or garbage body is measured failed",
  {
    fault: Schema.Literals(["body-cut", "crash", "not-found", "garbage"]),
    target: Schema.Literals(["/rpc", "/swag", "/api/execute"]),
  },
  ({ fault, target }) =>
    Effect.gen(function* midStreamFaults() {
      const requested: string[] = [];
      const site = yield* healthySite("test-generation", "fresh", requested);

      const client = HttpClient.make((request) => {
        const body = Predicate.isTagged(request.body, "Uint8Array")
          ? new TextDecoder().decode(request.body.body)
          : "";

        const path = isRpcUrl(request.url)
          ? "/rpc"
          : new URL(request.url).pathname;

        const aimed =
          path === target &&
          (target !== "/api/execute" || body.includes("tools.search"));

        if (!aimed) {
          return site.execute(request);
        }

        if (fault === "crash") {
          return Effect.die(new Error("client defect"));
        }

        const response = {
          "body-cut": new Response(cutBody(), {
            headers: { "content-type": "application/json" },
            status: 200,
          }),
          garbage: new Response("<html>not the answer</html>", {
            headers: { "content-type": "application/json" },
            status: 200,
          }),
          "not-found": new Response("Not found", { status: 404 }),
        }[fault];

        return Effect.succeed(HttpClientResponse.fromWeb(request, response));
      });

      const results = yield* postDeployChecks(
        "https://example.com",
        "test-generation",
        0,
        {
          contentRetry: { ...contentVersionRetryDefaults, deadlineMs: 0 },
          protocolRetry: noRetry,
          thirdParty: "exclude",
        }
      ).pipe(Effect.provideService(HttpClient.HttpClient, client));

      const check = {
        "/api/execute": "execute-round-trip",
        "/rpc": "rpc-search",
        "/swag": "swag-page",
      }[target];

      const verdict = results.find((row) => row.check === check);

      expect(verdict?.outcome).toBe(
        fault === "body-cut" || fault === "crash" ? "errored" : "failed"
      );
      expect(
        results
          .filter((row) => row.check !== check)
          .every((row) => gateOutcome(row) === "pass")
      ).toBe(true);
    }).pipe(Effect.scoped),
  { arbitrary: { runs: 60 } }
);

it.prop(
  "Retry-After waits only for plain non-negative seconds, capped at 65 s; anything else waits the full cap",
  {
    junk: Schema.Literals([
      "",
      "   ",
      "-5",
      "1e308",
      "Infinity",
      "Wed, 21 Oct 2026 07:28:00 GMT",
      "soon",
    ]),
    seconds: Schema.Int.check(Schema.isBetween({ maximum: 200, minimum: 0 })),
  },
  ({ junk, seconds }) => {
    expect(rateLimitWaitMs(` ${seconds} `)).toBe(
      Math.min(seconds * 1000, rateLimitWaitCapMs)
    );
    expect(rateLimitWaitMs(`${seconds}.5`)).toBe(
      Math.min(seconds * 1000 + 500, rateLimitWaitCapMs)
    );
    expect(rateLimitWaitMs(junk)).toBe(rateLimitWaitCapMs);
  }
);

it.effect.prop(
  "a site-wide 429 in qualification waits out one window per run, then every first-party check holds",
  { retryAfter: Schema.Literals(["absent", "10", "120"]) },
  ({ retryAfter }) =>
    Effect.gen(function* oneWindowPerRun() {
      const requested: string[] = [];
      const site = yield* healthySite("test-generation", "fresh", requested);

      const client = HttpClient.make((request) => {
        const path = new URL(request.url).pathname;
        const content = new URL(request.url).searchParams.has("__rat_version");

        if (content || path === "/") {
          return site.execute(request);
        }

        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json(
              { error: "slow down" },
              {
                headers:
                  retryAfter === "absent" ? {} : { "retry-after": retryAfter },
                status: 429,
              }
            )
          )
        );
      });

      const started = yield* Clock.currentTimeMillis;

      const results = yield* runOnActorClock(
        postDeployChecks("https://example.com", "test-generation", 0, {
          contentRetry: { ...contentVersionRetryDefaults, deadlineMs: 0 },
          rateLimit: "wait-once",
          thirdParty: "exclude",
        }).pipe(
          Effect.provideService(HttpClient.HttpClient, client),
          Effect.zip(Clock.currentTimeMillis)
        ),
        rateLimitWaitCapMs + 30_000
      );

      const [verdicts, finished] = results;

      const firstParty = verdicts.filter(
        (row) =>
          !row.check.includes("content-version") && row.check !== "route:/"
      );

      expect(finished - started).toBe(
        rateLimitWaitMs(retryAfter === "absent" ? undefined : retryAfter)
      );
      expect(firstParty.length).toBeGreaterThan(20);
      expect(
        firstParty.every((row) => row.reason === "first-party-rate-limited")
      ).toBe(true);
    }).pipe(Effect.scoped),
  { arbitrary: { runs: 6 } }
);

it.effect.prop(
  "a try that never answers is cut off at 15 s, a stalled retry after 5 s, and both hold",
  { stall: Schema.Literals(["first-try", "retry"]) },
  ({ stall }) =>
    Effect.gen(function* boundedTries() {
      const requested: string[] = [];
      const site = yield* healthySite("test-generation", "fresh", requested);
      let tries = 0;

      const client = HttpClient.make((request) => {
        if (new URL(request.url).pathname !== "/swag") {
          return site.execute(request);
        }

        tries += 1;

        if (stall === "retry" && tries === 1) {
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response("Unavailable", { status: 503 })
            )
          );
        }

        return Effect.never;
      });

      const started = yield* Clock.currentTimeMillis;

      const [verdicts, finished] = yield* runOnActorClock(
        postDeployChecks("https://example.com", "test-generation", 0, {
          contentRetry: { ...contentVersionRetryDefaults, deadlineMs: 0 },
          thirdParty: "exclude",
        }).pipe(
          Effect.provideService(HttpClient.HttpClient, client),
          Effect.zip(Clock.currentTimeMillis)
        ),
        30_000
      );

      const swag = verdicts.find((row) => row.check === "swag-page");

      expect(swag?.outcome).toBe("errored");
      expect(tries).toBe(stall === "first-try" ? 1 : 2);
      expect(finished - started).toBe(
        stall === "first-try"
          ? firstAttemptTimeoutMs
          : protocolRetryDefaults.initialDelayMs + 5000
      );
    }).pipe(Effect.scoped),
  { arbitrary: { runs: 4 } }
);

it.effect.prop(
  "an /rpc answer that arrives as a defect frame or breaks the search schema is measured failed",
  { answer: Schema.Literals(["healthy", "defect-frame", "schema-invalid"]) },
  ({ answer }) =>
    Effect.gen(function* brokenRpcAnswers() {
      const healthy = yield* searchServer(1);
      const dying = yield* searchServer(1, "dies");

      const client = HttpClient.make((request) => {
        const body = Predicate.isTagged(request.body, "Uint8Array")
          ? new TextDecoder().decode(request.body.body)
          : "";

        if (answer === "defect-frame") {
          return answerRpc(dying, request, body);
        }

        const served = answerRpc(healthy, request, body);

        if (answer === "healthy") {
          return served;
        }

        return served.pipe(
          Effect.flatMap((response) => response.text),
          Effect.map((text) => {
            expect(text).toContain('"total":1');

            return HttpClientResponse.fromWeb(
              request,
              new Response(text.replace('"total":1', '"total":"one"'), {
                headers: { "content-type": "application/json" },
                status: 200,
              })
            );
          })
        );
      });

      const verdict = yield* rpcSearchCheck(
        "https://example.com",
        noRetry
      ).pipe(Effect.provideService(HttpClient.HttpClient, client));

      expect(verdict.outcome).toBe(answer === "healthy" ? "passed" : "failed");
    }).pipe(Effect.scoped),
  { arbitrary: { runs: 9 } }
);
