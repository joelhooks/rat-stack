import { ExecuteError } from "@rat-stack/capability";
import { toRpcGroup } from "@rat-stack/capability/rpc-group";
import { gateOutcome, runCheck } from "@rat-stack/check-harness";
import type { Verdict } from "@rat-stack/check-harness";
import { searchContract } from "@rat-stack/core/contracts";
import { SwagOffline, SwagStockOutput } from "@rat-stack/core/swag";
import {
  Cause,
  Clock,
  Config,
  DateTime,
  Effect,
  Layer,
  Match,
  Option,
  Ref,
  Result,
  Schema,
} from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as RpcClient from "effect/rpc/RpcClient";
import type { RpcClientError } from "effect/rpc/RpcClientError";
import * as RpcSerialization from "effect/rpc/RpcSerialization";

import { DeployStepError } from "./contracts.js";
import { runPoll } from "./poll-machine.js";
import type { PollOptions } from "./poll-machine.js";
import { logSafeDeployFailure } from "./safe-failure-log.js";

const decodeRetryDeadline = Schema.decodeEffect(
  Schema.Int.check(Schema.isBetween({ maximum: 600_000, minimum: 0 }))
);

const ToolsResponse = Schema.Struct({
  result: Schema.Struct({
    tools: Schema.Array(Schema.Struct({ name: Schema.String })),
  }),
});

const ExecuteResponse = Schema.Struct({
  result: Schema.Struct({ id: Schema.String, text: Schema.NonEmptyString }),
});

const SearchResponse = Schema.Struct({
  result: Schema.Struct({
    structuredContent: Schema.Struct({
      matches: Schema.Array(Schema.Struct({ id: Schema.String })),
    }),
  }),
});

const SandboxResponse = ExecuteError;

const ReadyResponse = Schema.Struct({
  cacheHit: Schema.optionalKey(Schema.Boolean),
  cached: Schema.optionalKey(Schema.Boolean),
  level: Schema.optionalKey(Schema.Finite),
  levelName: Schema.optionalKey(Schema.String),
  scannedAt: Schema.optionalKey(Schema.String),
  siteError: Schema.optionalKey(Schema.Struct({ httpStatus: Schema.Finite })),
});

interface ReadinessObservation {
  readonly document: typeof ReadyResponse.Type;
  readonly status: number;
}

const RateDocument = Schema.Struct({
  paths: Schema.Struct({
    "/api/execute": Schema.Struct({
      post: Schema.Struct({
        responses: Schema.Record(Schema.String, Schema.Unknown),
      }),
    }),
  }),
});

const { group: readerSearchGroup } = toRpcGroup([searchContract]);

const SwagStockReply = Schema.fromJsonString(
  Schema.Union([SwagStockOutput, SwagOffline])
);

const decodeTools = Schema.decodeUnknownOption(
  Schema.fromJsonString(ToolsResponse)
);

const decodeExecute = Schema.decodeUnknownOption(
  Schema.fromJsonString(ExecuteResponse)
);

const decodeSearch = Schema.decodeUnknownOption(
  Schema.fromJsonString(SearchResponse)
);

const decodeSandbox = Schema.decodeUnknownOption(
  Schema.fromJsonString(SandboxResponse)
);

const decodeRateDocument = Schema.decodeUnknownOption(
  Schema.fromJsonString(RateDocument)
);

export const protocolRetryDefaults: PollOptions = {
  deadlineMs: 6000,
  initialDelayMs: 2000,
  maximumDelayMs: 4000,
};

export const rateLimitWaitCapMs = 65_000;

export const firstAttemptTimeoutMs = 15_000;

const minimumRetryTimeoutMs = 5000;

export interface RateLimitBudget {
  readonly policy: "hold" | "wait-once";
  readonly waited: Ref.Ref<boolean>;
}

export const rateLimitBudget = (policy: RateLimitBudget["policy"]) =>
  Ref.make(false).pipe(
    Effect.map((waited): RateLimitBudget => ({ policy, waited }))
  );

const workerExceptionPage = /error(?: code)?:?\s*1101/iu;

const retryAfterSeconds = /^\d+(?:\.\d+)?$/u;

interface BufferedAnswer {
  readonly body: ArrayBuffer;
  readonly response: HttpClientResponse.HttpClientResponse;
}

export const retriesServerError = (status: number, body: ArrayBuffer) =>
  status >= 500 && !workerExceptionPage.test(new TextDecoder().decode(body));

export const rateLimitWaitMs = (retryAfter: string | undefined) => {
  const raw = retryAfter?.trim() ?? "";

  return retryAfterSeconds.test(raw)
    ? Math.min(Number(raw) * 1000, rateLimitWaitCapMs)
    : rateLimitWaitCapMs;
};

const rebuilt = ({ body, response }: BufferedAnswer) =>
  HttpClientResponse.fromWeb(
    response.request,
    new Response(body.byteLength === 0 ? null : body, {
      headers: response.headers,
      status: response.status,
    })
  );

const sendPatiently = Effect.fn("firstPartyClient.send")(
  function* sendPatiently(
    send: Effect.Effect<
      HttpClientResponse.HttpClientResponse,
      HttpClientError.HttpClientError
    >,
    request: HttpClientRequest.HttpClientRequest,
    retry: PollOptions
  ) {
    const tries = yield* Ref.make(0);

    const { attempts } = yield* runPoll(
      (remainingMs) =>
        Effect.gen(function* boundedAttempt() {
          const earlier = yield* Ref.getAndUpdate(tries, (count) => count + 1);

          return yield* Effect.result(
            send.pipe(
              Effect.flatMap((response) =>
                response.arrayBuffer.pipe(
                  Effect.map((body): BufferedAnswer => ({ body, response }))
                )
              ),
              Effect.timeoutOrElse({
                duration:
                  earlier === 0
                    ? firstAttemptTimeoutMs
                    : Math.max(minimumRetryTimeoutMs, remainingMs),
                orElse: () =>
                  Effect.fail(
                    new HttpClientError.HttpClientError({
                      reason: new HttpClientError.TransportError({
                        description: "first-party-attempt-timeout",
                        request,
                      }),
                    })
                  ),
              })
            )
          );
        }).pipe(
          Effect.map((observation) => ({
            observation,
            settled:
              Result.isFailure(observation) ||
              !retriesServerError(
                observation.success.response.status,
                observation.success.body
              ),
          }))
        ),
      retry
    );

    const last = attempts.at(-1)?.observation;

    if (last === undefined) {
      return yield* Effect.die("first-party-poll-without-attempt");
    }

    return last;
  }
);

const isRateLimited = (
  answer: Result.Result<BufferedAnswer, HttpClientError.HttpClientError>
) => Result.isSuccess(answer) && answer.success.response.status === 429;

const waitsOut = Effect.fn("firstPartyClient.waitsOut")(function* waitsOut(
  budget: RateLimitBudget,
  answer: Result.Result<BufferedAnswer, HttpClientError.HttpClientError>
) {
  if (budget.policy === "hold" || !isRateLimited(answer)) {
    return false;
  }

  return !(yield* Ref.getAndSet(budget.waited, true));
});

export const firstPartyClient = (
  client: HttpClient.HttpClient,
  retry: PollOptions,
  rateLimit: RateLimitBudget
) =>
  HttpClient.transform(client, (send, request) =>
    Effect.gen(function* patientAnswer() {
      const first = yield* sendPatiently(send, request, retry);

      const answer = (yield* waitsOut(rateLimit, first))
        ? yield* Effect.sleep(
            Result.isSuccess(first)
              ? rateLimitWaitMs(first.success.response.headers["retry-after"])
              : rateLimitWaitCapMs
          ).pipe(Effect.andThen(sendPatiently(send, request, retry)))
        : first;

      if (Result.isFailure(answer)) {
        return yield* answer.failure;
      }

      const response = rebuilt(answer.success);

      if (response.status === 429) {
        return yield* new HttpClientError.HttpClientError({
          reason: new HttpClientError.StatusCodeError({
            description: "first-party-rate-limited",
            request: response.request,
            response,
          }),
        });
      }

      return response;
    })
  );

export type FirstPartyFailure =
  | HttpClientError.HttpClientError
  | RpcClientError;

const answeredStatus = (cause: HttpClientError.HttpClientErrorReason) =>
  Match.value(cause).pipe(
    Match.tag("StatusCodeError", (reason) =>
      Option.some(reason.response.status)
    ),
    Match.orElse(() => Option.none<number>())
  );

const rpcAnsweredStatus = (error: RpcClientError) =>
  Match.value(error.reason).pipe(
    Match.tag("HttpError", (reason) =>
      reason.cause instanceof HttpClientError.StatusCodeError
        ? Option.some(reason.cause.response.status)
        : Option.none<number>()
    ),
    Match.orElse(() => Option.none<number>())
  );

const failedStatus = (error: FirstPartyFailure) =>
  Match.value(error).pipe(
    Match.tag("HttpClientError", (failure) => answeredStatus(failure.reason)),
    Match.tag("RpcClientError", rpcAnsweredStatus),
    Match.exhaustive
  );

export const isRateLimitFailure = (error: FirstPartyFailure) =>
  Option.contains(failedStatus(error), 429);

const rpcAnsweredWrongly = (error: RpcClientError) =>
  Match.value(error.reason).pipe(
    Match.tag("RpcClientDefect", () => true),
    Match.tag(
      "HttpError",
      (reason) =>
        reason.kind === "EmptyBodyError" ||
        Option.exists(rpcAnsweredStatus(error), (status) => status !== 429)
    ),
    Match.orElse(() => false)
  );

const decodedAnswer = <A>(
  response: HttpClientResponse.HttpClientResponse,
  expectedStatus: number,
  decode: (text: string) => Option.Option<A>,
  accept: (document: A) => boolean
) =>
  response.text.pipe(
    Effect.map(
      (text) =>
        response.status === expectedStatus &&
        Option.exists(decode(text), accept)
    )
  );

export type ThirdPartyChecks = "include" | "exclude";

const measuredVerdict = Effect.fn("measuredVerdict")(function* measuredVerdict(
  check: string,
  answer: Option.Option<boolean>
) {
  const observedAt = yield* Clock.currentTimeMillis;

  if (Option.isNone(answer)) {
    return {
      check,
      control: 0,
      counts: { observed: 1 },
      exitCode: 3,
      observedAt,
      outcome: "errored",
      reason: "first-party-rate-limited",
      status: "hold",
    } satisfies Verdict;
  }

  const passed = answer.value;

  return {
    check,
    control: 1,
    counts: { observed: 1 },
    observedAt,
    reason: passed ? "behavior-confirmed" : "behavior-mismatch",
    ...(passed
      ? { exitCode: 0, outcome: "passed", status: "green" }
      : { exitCode: 2, outcome: "failed", status: "red" }),
  } satisfies Verdict;
});

export const measuredCheck = <E, R>(
  check: string,
  work: Effect.Effect<boolean, E, R>
) =>
  runCheck(
    check,
    work.pipe(
      Effect.flatMap((passed) => measuredVerdict(check, Option.some(passed)))
    )
  );

export const firstPartyCheck = <R>(
  check: string,
  work: Effect.Effect<boolean, FirstPartyFailure, R>
) =>
  runCheck(
    check,
    work.pipe(
      Effect.map(Option.some),
      Effect.catchIf(isRateLimitFailure, () => Effect.succeedNone),
      Effect.flatMap((answer) => measuredVerdict(check, answer))
    )
  );

export const rpcSearchCheck = (
  url: string,
  retry: PollOptions = protocolRetryDefaults,
  rateLimit?: RateLimitBudget
) =>
  firstPartyCheck(
    "rpc-search",
    Effect.gen(function* browserSearch() {
      const answered = yield* Ref.make(false);

      const client = HttpClient.transformResponse(
        HttpClient.filterStatusOk(
          firstPartyClient(
            yield* HttpClient.HttpClient,
            retry,
            rateLimit ?? (yield* rateLimitBudget("hold"))
          )
        ),
        Effect.tap(() => Ref.set(answered, true))
      );

      return yield* Effect.gen(function* searchOverRpc() {
        const rpc = yield* RpcClient.make(readerSearchGroup);
        const found = yield* rpc.search({ limit: 1, query: "cartridge" });

        return found.matches.length > 0;
      }).pipe(
        Effect.provide(
          RpcClient.layerProtocolHttp({ url: `${url}/rpc` }).pipe(
            Layer.provide([
              RpcSerialization.layerJson,
              Layer.succeed(HttpClient.HttpClient, client),
            ])
          )
        ),
        Effect.scoped,
        Effect.catchTag("AssetReadError", () => Effect.succeed(false)),
        Effect.catchIf(rpcAnsweredWrongly, () => Effect.succeed(false)),
        Effect.catchCause((cause) =>
          Effect.gen(function* defectAfterAnswer() {
            const brokenAnswer =
              Cause.hasDies(cause) &&
              !Cause.hasInterrupts(cause) &&
              (yield* Ref.get(answered));

            if (brokenAnswer) {
              return false;
            }

            return yield* Effect.failCause(cause);
          })
        )
      );
    })
  );

const readinessHoldReason = (fresh: boolean, siteFailed: boolean) => {
  if (!fresh) {
    return "readiness-scan-freshness-unverified";
  }

  return siteFailed ? "scanner-reported-site-error" : "behavior-mismatch";
};

export const settledReadinessCheck = Effect.fn("settledReadinessCheck")(
  function* settledReadinessCheck<E, R>(
    work: Effect.Effect<ReadinessObservation, E, R>,
    appliedAt: number
  ) {
    const attempts: Verdict[] = [];

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const startedAt = yield* Clock.currentTimeMillis;

      const verdict = yield* runCheck(
        "agent-readiness",
        Effect.gen(function* observeReadiness() {
          const { document, status } = yield* work;

          const scanned =
            document.scannedAt === undefined
              ? Option.none()
              : DateTime.make(document.scannedAt);

          const fresh =
            Option.isSome(scanned) &&
            DateTime.toEpochMillis(scanned.value) >= appliedAt;

          const siteFailed = document.siteError !== undefined;

          const evidence = {
            check: "agent-readiness",
            counts: { observed: 1 },
            observedAt: yield* Clock.currentTimeMillis,
            provenance: [
              {
                fetchedAt: yield* Clock.currentTimeMillis,
                id: `agent-readiness:${attempt + 1}`,
                source: "https://isitagentready.com/api/scan",
                status: `http=${status};scan=${document.scannedAt ?? "missing"};cached=${document.cached ?? "unknown"};cacheHit=${document.cacheHit ?? "unknown"};siteHttp=${document.siteError?.httpStatus ?? "none"}`,
              },
            ],
          };

          const passed =
            fresh && status === 200 && !siteFailed && document.level === 5;

          if (passed) {
            return {
              ...evidence,
              control: 1,
              exitCode: 0,
              outcome: "passed",
              reason: "behavior-confirmed",
              status: "green",
            } satisfies Verdict;
          }

          const holdReason = readinessHoldReason(fresh, siteFailed);

          return {
            ...evidence,
            control: 0,
            exitCode: 3,
            outcome: "errored",
            reason: holdReason,
            status: "hold",
          } satisfies Verdict;
        })
      );

      const durationMs = (yield* Clock.currentTimeMillis) - startedAt;
      attempts.push({ ...verdict, counts: { ...verdict.counts, durationMs } });

      if (gateOutcome(verdict) === "pass" || attempt === 1) {
        return {
          ...verdict,
          counts: {
            ...verdict.counts,
            attempts: attempts.length,
            failedAttempts: attempts.filter(
              (row) => gateOutcome(row) !== "pass"
            ).length,
          },
          provenance: attempts.flatMap((row, index) => [
            {
              fetchedAt: row.observedAt,
              id: `attempt:${index + 1}`,
              source: "https://isitagentready.com/api/scan",
              status: `${row.status}:${row.reason}:durationMs=${row.counts.durationMs}`,
            },
            ...(row.provenance ?? []),
          ]),
        } satisfies Verdict;
      }
    }

    return yield* Effect.die("readiness-attempts-exhausted-without-verdict");
  }
);

export const contentVersionCheck = Effect.fn("contentVersionCheck")(
  function* contentVersionCheck(
    base: string,
    route: string,
    generation: string
  ) {
    const client = yield* HttpClient.HttpClient;
    const observedAt = yield* Clock.currentTimeMillis;
    const url = `${base}${route}?__rat_version=${encodeURIComponent(generation)}&__rat_probe=${observedAt}`;

    return yield* runCheck(
      `content-version:${route}`,
      Effect.gen(function* observeContentVersion() {
        const response = yield* client.execute(
          HttpClientRequest.get(url).pipe(
            HttpClientRequest.setHeaders({
              accept: "text/markdown",
              "accept-encoding": "identity",
            })
          )
        );

        const { etag } = response.headers;

        const evidence = {
          check: `content-version:${route}`,
          counts: { observed: 1 },
          deploymentVersion: generation,
          observedAt,
          provenance: [
            {
              fetchedAt: observedAt,
              id: route,
              source: url,
              status: `http=${response.status};etag=${etag ?? "missing"}`,
            },
          ],
        };

        if (response.status === 429) {
          return {
            ...evidence,
            control: 0,
            exitCode: 3,
            outcome: "errored",
            reason: "first-party-rate-limited",
            status: "hold",
          } satisfies Verdict;
        }

        if (response.status !== 200) {
          return {
            ...evidence,
            control: 1,
            exitCode: 2,
            outcome: "failed",
            reason: "content-version-http-status",
            status: "red",
          } satisfies Verdict;
        }

        if (etag === undefined || etag.trim().length === 0) {
          return {
            ...evidence,
            control: 0,
            exitCode: 3,
            outcome: "errored",
            reason: "content-version-header-missing",
            status: "hold",
          } satisfies Verdict;
        }

        const passed =
          response.status === 200 &&
          etag.replace(/^W\//u, "") ===
            `"${generation}:default:${encodeURIComponent(route)}"`;

        return {
          ...evidence,
          control: 1,
          reason: passed
            ? "content-version-confirmed"
            : "content-version-mismatch",
          resourceVersion: etag,
          ...(passed
            ? { exitCode: 0, outcome: "passed", status: "green" }
            : { exitCode: 2, outcome: "failed", status: "red" }),
        } satisfies Verdict;
      })
    );
  }
);

export const htmlContentVersionCheck = Effect.fn("htmlContentVersionCheck")(
  function* htmlContentVersionCheck(
    base: string,
    route: string,
    generation: string
  ) {
    const client = yield* HttpClient.HttpClient;
    const observedAt = yield* Clock.currentTimeMillis;
    const url = `${base}${route}?__rat_version=${encodeURIComponent(generation)}&__rat_probe=${observedAt}`;

    return yield* runCheck(
      `html-content-version:${route}`,
      Effect.gen(function* observeHtmlContentVersion() {
        const response = yield* client.execute(
          HttpClientRequest.get(url).pipe(
            HttpClientRequest.setHeaders({
              accept: "text/html",
              "accept-encoding": "identity",
            })
          )
        );

        const served = response.headers["x-content-generation"];

        const evidence = {
          check: `html-content-version:${route}`,
          counts: { observed: 1 },
          deploymentVersion: generation,
          observedAt,
          provenance: [
            {
              fetchedAt: observedAt,
              id: route,
              source: url,
              status: `http=${response.status};generation=${served ?? "missing"}`,
            },
          ],
        };

        if (response.status === 429) {
          return {
            ...evidence,
            control: 0,
            exitCode: 3,
            outcome: "errored",
            reason: "first-party-rate-limited",
            status: "hold",
          } satisfies Verdict;
        }

        if (response.status !== 200) {
          return {
            ...evidence,
            control: 1,
            exitCode: 2,
            outcome: "failed",
            reason: "content-version-http-status",
            status: "red",
          } satisfies Verdict;
        }

        if (served === undefined || served.trim().length === 0) {
          return {
            ...evidence,
            control: 0,
            exitCode: 3,
            outcome: "errored",
            reason: "html-content-generation-header-missing",
            status: "hold",
          } satisfies Verdict;
        }

        const passed = response.status === 200 && served.trim() === generation;

        return {
          ...evidence,
          control: 1,
          reason: passed
            ? "content-version-confirmed"
            : "content-version-mismatch",
          resourceVersion: served,
          ...(passed
            ? { exitCode: 0, outcome: "passed", status: "green" }
            : { exitCode: 2, outcome: "failed", status: "red" }),
        } satisfies Verdict;
      })
    );
  }
);

export const contentVersionRetryDefaults = {
  deadlineMs: 120_000,
  initialDelayMs: 1000,
  maximumDelayMs: 10_000,
};

export const settledContentVersionCheck = Effect.fn(
  "settledContentVersionCheck"
)(function* settledContentVersionCheck<E, R>(
  work: Effect.Effect<Verdict, E, R>,
  options = contentVersionRetryDefaults
) {
  const { attempts, elapsedMs } = yield* runPoll(
    (remainingMs) =>
      runCheck(
        "content-version",
        work.pipe(Effect.timeout(Math.max(1, remainingMs)))
      ).pipe(
        Effect.map((verdict) => ({
          observation: verdict,
          settled:
            gateOutcome(verdict) === "pass" ||
            (verdict.reason !== "content-version-mismatch" &&
              verdict.reason !== "content-version-http-status"),
        }))
      ),
    options
  );

  const rows = attempts.map((row) => row.observation);
  const verdict = rows.at(-1);

  if (verdict === undefined) {
    return yield* Effect.die("content-version-poll-without-attempt");
  }

  return {
    ...verdict,
    counts: {
      ...verdict.counts,
      attempts: rows.length,
      deadlineMs: options.deadlineMs,
      durationMs: elapsedMs,
      failedAttempts: rows.filter((row) => gateOutcome(row) !== "pass").length,
    },
    provenance: rows.flatMap((row, index) => [
      {
        fetchedAt: row.observedAt,
        id: `content-attempt:${index + 1}`,
        source: "content-version-check",
        status: `${row.status}:${row.reason}`,
      },
      ...(row.provenance ?? []),
    ]),
  } satisfies Verdict;
});

export const postDeployChecks = Effect.fn("postDeployChecks")(
  function* postDeployChecks(
    base: string,
    contentGeneration: string,
    appliedAt: number,
    options: {
      readonly contentRetry?: typeof contentVersionRetryDefaults;
      readonly protocolRetry?: PollOptions;
      readonly rateLimit?: RateLimitBudget["policy"];
      readonly thirdParty?: ThirdPartyChecks;
    } = {}
  ) {
    const {
      contentRetry,
      protocolRetry = protocolRetryDefaults,
      rateLimit = "hold",
      thirdParty = "include",
    } = options;

    const retry = contentRetry ?? {
      ...contentVersionRetryDefaults,
      deadlineMs: yield* Config.Int("DEPLOY_CONTENT_VERSION_DEADLINE_MS").pipe(
        Config.withDefault(contentVersionRetryDefaults.deadlineMs)
      ),
    };

    yield* decodeRetryDeadline(retry.deadlineMs);

    const thirdPartyClient = yield* HttpClient.HttpClient;
    const budget = yield* rateLimitBudget(rateLimit);
    const client = firstPartyClient(thirdPartyClient, protocolRetry, budget);
    const url = base.replace(/\/$/u, "");

    const verdicts: Verdict[] = [
      yield* settledContentVersionCheck(
        contentVersionCheck(url, "/", contentGeneration),
        retry
      ),
      yield* settledContentVersionCheck(
        contentVersionCheck(url, "/index.md", contentGeneration),
        retry
      ),
      yield* settledContentVersionCheck(
        htmlContentVersionCheck(url, "/", contentGeneration),
        retry
      ),
      yield* settledContentVersionCheck(
        htmlContentVersionCheck(url, "/news", contentGeneration),
        retry
      ),
    ];

    for (const route of [
      "/",
      "/llms.txt",
      "/openapi.json",
      "/.well-known/mcp.json",
      "/.well-known/agent-skills/index.json",
    ]) {
      verdicts.push(
        yield* firstPartyCheck(
          `route:${route}`,
          client
            .get(`${url}${route}`)
            .pipe(Effect.map((response) => response.status === 200))
        )
      );
    }

    for (const accept of ["text/html", "text/markdown"]) {
      verdicts.push(
        yield* firstPartyCheck(
          `tokenmaxx-indexable:${accept}`,
          Effect.gen(function* workshopIndexability() {
            const response = yield* client.get(`${url}/tokenmaxx`, {
              headers: { accept },
            });

            const body = yield* response.text;

            return (
              response.status === 200 &&
              response.headers["x-robots-tag"]?.includes("noindex") !== true &&
              !body.includes('<meta name="robots" content="noindex"') &&
              (accept === "text/html" ||
                response.headers["cache-control"]?.includes("no-store") ===
                  true)
            );
          })
        )
      );
    }

    verdicts.push(
      yield* firstPartyCheck(
        "cafe-submission-pointer:/llms.txt",
        Effect.gen(function* cafeSubmissionPointerCheck() {
          const response = yield* client.get(`${url}/llms.txt`);
          const text = yield* response.text;

          return (
            response.status === 200 &&
            text.includes(
              "/news.md#suggest-a-story-or-project-through-your-agent"
            )
          );
        })
      )
    );

    for (const route of ["/news", "/directory"]) {
      verdicts.push(
        yield* firstPartyCheck(
          `cafe-submission-guide:${route}`,
          Effect.gen(function* cafeSubmissionGuideCheck() {
            const response = yield* client.get(`${url}${route}`, {
              headers: { accept: "text/markdown" },
            });

            const text = yield* response.text;

            return (
              response.status === 200 &&
              text.includes("cafe-news.yml") &&
              text.includes("cafe-project.yml") &&
              text.includes(
                "File only after the person approves that exact issue."
              ) &&
              text.includes("Listing is not guaranteed.")
            );
          })
        )
      );
    }

    verdicts.push(
      yield* firstPartyCheck(
        "tokenmaxx-sitemap",
        Effect.gen(function* workshopSitemap() {
          const response = yield* client.get(`${url}/sitemap.xml`);
          const body = yield* response.text;

          return (
            response.status === 200 &&
            body.includes(`<loc>${url}/tokenmaxx</loc>`) &&
            !body.includes(`<loc>${url}/tokenmaxx/`)
          );
        })
      ),
      yield* firstPartyCheck(
        "markdown-canonicals",
        Effect.gen(function* markdownCanonicals() {
          const matches = yield* Effect.forEach(
            ["/AGENTS.md", "/README.md", "/VISION.md", "/log.md"],
            (route) =>
              client
                .get(`${url}${route}`)
                .pipe(
                  Effect.map(
                    (response) =>
                      response.status === 200 &&
                      response.headers.link?.includes(
                        `<${url}${route === "/log.md" ? "/log" : route}>; rel="canonical"`
                      ) === true
                  )
                )
          );

          return matches.every(Boolean);
        })
      )
    );

    for (const route of [
      "/tokenmaxx/confirm?token=invalid",
      "/tokenmaxx/unsubscribe?token=invalid",
      "/tokenmaxx/interest",
      "/tokenmaxx/four-comma-club.jpg",
    ]) {
      verdicts.push(
        yield* firstPartyCheck(
          `tokenmaxx-noindex:${route}`,
          client
            .get(`${url}${route}`)
            .pipe(
              Effect.map(
                (response) =>
                  response.headers["x-robots-tag"]?.includes("noindex") === true
              )
            )
        )
      );
    }

    const post = (
      route: string,
      json: string,
      headers: Readonly<Record<string, string>> = {}
    ) =>
      client.execute(
        HttpClientRequest.post(`${url}${route}`).pipe(
          HttpClientRequest.setHeaders({
            "content-type": "application/json",
            ...headers,
          }),
          HttpClientRequest.bodyText(json, "application/json")
        )
      );

    verdicts.push(
      yield* firstPartyCheck(
        "swag-page",
        Effect.gen(function* swagPageCheck() {
          const response = yield* client.get(`${url}/swag`);
          const text = yield* response.text;

          return (
            response.status === 200 &&
            response.headers["cache-control"]?.includes("no-store") === true &&
            text.includes("# Swag from ratstack.sh") &&
            text.includes("## What we keep and show")
          );
        })
      ),
      yield* firstPartyCheck(
        "swag-stock-shape",
        Effect.gen(function* swagStockCheck() {
          const response = yield* post("/api/swagStock", "{}");
          const text = yield* response.text;

          return Schema.decodeUnknownOption(SwagStockReply)(text).pipe(
            Option.isSome
          );
        })
      )
    );

    const mcpHeaders = {
      "MCP-Protocol-Version": "2026-07-28",
      accept: "application/json, text/event-stream",
    };

    const meta = {
      "io.modelcontextprotocol/clientCapabilities": {},
      "io.modelcontextprotocol/clientInfo": {
        name: "rat-stack-checks",
        version: "0.1.0",
      },
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    };

    verdicts.push(
      yield* firstPartyCheck(
        "mcp-tools-list",
        post(
          "/mcp",
          JSON.stringify({
            id: "deploy-tools",
            jsonrpc: "2.0",
            method: "tools/list",
            params: { _meta: meta },
          }),
          { ...mcpHeaders, "Mcp-Method": "tools/list" }
        ).pipe(
          Effect.flatMap((response) =>
            decodedAnswer(response, 200, decodeTools, ({ result }) =>
              ["search", "read", "execute"].every((name) =>
                result.tools.some((tool) => tool.name === name)
              )
            )
          )
        )
      ),
      yield* firstPartyCheck(
        "execute-round-trip",
        post(
          "/api/execute",
          JSON.stringify({
            code: 'const found = await tools.search({ query: "learn-rat-stack", limit: 1 }); return await tools.read({ id: found.matches[0].id });',
          })
        ).pipe(
          Effect.flatMap((response) =>
            decodedAnswer(
              response,
              200,
              decodeExecute,
              ({ result }) =>
                result.id === "ratstack://skills/learn-rat-stack" &&
                result.text.trim().length > 0
            )
          )
        )
      ),
      yield* firstPartyCheck(
        "sandbox-network-refused",
        post(
          "/api/execute",
          JSON.stringify({
            code: 'return await fetch("https://example.com");',
          })
        ).pipe(
          Effect.flatMap((response) =>
            decodedAnswer(
              response,
              422,
              decodeSandbox,
              (failure) =>
                failure.kind === "ExecutionFailure" &&
                (failure.message === "fetch is not defined" ||
                  failure.message
                    .toLowerCase()
                    .includes("not permitted to access the internet"))
            )
          )
        )
      ),
      yield* firstPartyCheck(
        "sandbox-timeout",
        post("/api/execute", JSON.stringify({ code: "while(true){}" })).pipe(
          Effect.flatMap((response) =>
            decodedAnswer(
              response,
              422,
              decodeSandbox,
              (failure) => failure.kind === "TimeoutExceeded"
            )
          )
        )
      ),
      yield* firstPartyCheck(
        "mcp-search",
        post(
          "/mcp",
          JSON.stringify({
            id: "deploy-search",
            jsonrpc: "2.0",
            method: "tools/call",
            params: {
              _meta: meta,
              arguments: { limit: 1, query: "learn-rat-stack" },
              name: "search",
            },
          }),
          { ...mcpHeaders, "Mcp-Method": "tools/call", "Mcp-Name": "search" }
        ).pipe(
          Effect.flatMap((response) =>
            decodedAnswer(
              response,
              200,
              decodeSearch,
              ({ result }) => result.structuredContent.matches.length > 0
            )
          )
        )
      ),
      yield* rpcSearchCheck(url, protocolRetry, budget),
      yield* firstPartyCheck(
        "execute-429-document",
        client
          .get(`${url}/openapi.json`)
          .pipe(
            Effect.flatMap((response) =>
              decodedAnswer(response, 200, decodeRateDocument, ({ paths }) =>
                Object.hasOwn(paths["/api/execute"].post.responses, "429")
              )
            )
          )
      )
    );

    if (thirdParty === "exclude") {
      return verdicts;
    }

    verdicts.push(
      yield* settledReadinessCheck(
        Effect.gen(function* agentReadiness() {
          const response = yield* thirdPartyClient.execute(
            HttpClientRequest.post("https://isitagentready.com/api/scan").pipe(
              HttpClientRequest.bodyText(
                JSON.stringify({ url }),
                "application/json"
              )
            )
          );

          const document =
            yield* HttpClientResponse.schemaBodyJson(ReadyResponse)(response);

          return { document, status: response.status };
        }),
        appliedAt
      )
    );

    return verdicts;
  },
  Effect.tapError((cause) =>
    logSafeDeployFailure(cause, "checks", "content-version-retry-input-invalid")
  ),
  Effect.mapError(
    () =>
      new DeployStepError({
        keys: ["DEPLOY_CONTENT_VERSION_DEADLINE_MS"],
        reason: "content-version-retry-input-invalid",
        step: "checks",
      })
  ),
  Effect.scoped
);
