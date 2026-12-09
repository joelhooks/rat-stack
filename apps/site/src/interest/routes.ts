import { toHttpApi } from "@rat-stack/capability/http-api";
import {
  CONFIRM_ANSWER,
  SubscriberConfirm,
  InterestDirectory,
  InterestGate,
  InterestMode,
  InterestRequest,
  InterestTokens,
  digestsMatch,
} from "@rat-stack/core/interest";
import type { SubscriberIntake } from "@rat-stack/core/interest";
import {
  IntakeApplications,
  IntakeErasure,
  IntakeRedeliver,
  JoinRetentionBackfill,
  joinRetentionBackfill,
  joinRetentionBackfillContract,
  intakeRedeliver,
  intakeRedeliverContract,
  intakeErase,
  intakeEraseContract,
  intakeApplications,
  intakeApplicationsContract,
} from "@rat-stack/core/join-interest";
import * as AlchemyHttp from "alchemy/Http";
import {
  Cause,
  Clock,
  Effect,
  Layer,
  Logger,
  Option,
  Schema,
  Stream,
} from "effect";
import type { Context } from "effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpRouter from "effect/http/HttpRouter";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as UrlParams from "effect/http/UrlParams";

import type { RateLimits } from "../rate-limits.js";
import {
  confirmInterest,
  interestCapabilities,
  refusalMessage,
} from "./handlers.js";
import { retentionDiagnostic } from "./join-retention-diagnostic.js";
import { confirmPage, resultPage } from "./pages.js";

export interface InterestOptions {
  readonly applications?: IntakeApplications["Service"] | undefined;
  readonly erasure?: IntakeErasure["Service"] | undefined;
  readonly backfill?: JoinRetentionBackfill["Service"] | undefined;
  readonly redelivery?: IntakeRedeliver["Service"] | undefined;
  readonly operatorToken?: string | undefined;
  readonly rateLimits?: RateLimits | undefined;
  readonly services: Context.Context<
    | SubscriberConfirm
    | SubscriberIntake
    | InterestDirectory
    | InterestMode
    | InterestTokens
  >;
}

const originOf = (request: HttpServerRequest.HttpServerRequest) =>
  new URL(request.url, "https://ratstack.sh").origin;

const clientIpOf = (request: HttpServerRequest.HttpServerRequest) =>
  request.headers["cf-connecting-ip"];

const userAgentOf = (request: HttpServerRequest.HttpServerRequest) =>
  request.headers["user-agent"] ?? "";

const gateFor = (rateLimits: RateLimits | undefined) =>
  Layer.succeed(InterestGate, {
    allow: Effect.fn("InterestGate.allow")((ip: string | undefined) =>
      rateLimits === undefined
        ? Effect.succeed(true)
        : rateLimits.limit("INTEREST_PER_IP", ip ?? "unknown")
    ),
  });

const requestFor = (request: HttpServerRequest.HttpServerRequest) =>
  Layer.succeed(InterestRequest, {
    ip: clientIpOf(request),
    origin: originOf(request),
    userAgent: userAgentOf(request),
  });

const interestApi = toHttpApi("ratstack.sh-interest", interestCapabilities, {
  prefix: "/api",
  provide: [
    {
      failure: Schema.Never,
      from: (request: HttpServerRequest.HttpServerRequest) =>
        Effect.succeed({
          ip: clientIpOf(request),
          origin: originOf(request),
          userAgent: userAgentOf(request),
        }),
      tag: InterestRequest,
    },
  ],
});

const formValue = (params: UrlParams.UrlParams, name: string) =>
  Option.getOrUndefined(UrlParams.getFirst(params, name));

const bearerOf = (request: HttpServerRequest.HttpServerRequest) => {
  const header = request.headers.authorization ?? "";

  return header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
};

const signupLink = {
  href: "/tokenmaxx#interested",
  label: "Return to signup",
} as const;

const DeleteBody = Schema.Union([
  Schema.Struct({ addresses: Schema.Array(Schema.String) }),
  Schema.Struct({ submissionIds: Schema.Array(Schema.String) }),
]);

const invalidLink = (origin: string) =>
  resultPage(origin, {
    heading: "This link isn't valid",
    link: signupLink,
    message: refusalMessage("invalid"),
    status: 410,
  });

const expiredLink = (origin: string) =>
  resultPage(origin, {
    heading: "This link has expired",
    link: signupLink,
    message: refusalMessage("expired"),
    status: 410,
  });

const confirmedPage = (origin: string) =>
  resultPage(origin, {
    heading: "You're confirmed",
    link: { href: "/", label: "Return to ratstack.sh" },
    message: CONFIRM_ANSWER,
    status: 200,
  });

const pageForOutcome = (
  origin: string,
  outcome: "confirmed" | "expired" | "invalid"
) => {
  if (outcome === "confirmed") {
    return confirmedPage(origin);
  }

  return outcome === "expired" ? expiredLink(origin) : invalidLink(origin);
};

const encoder = new TextEncoder();

const jsonArrayStream = (items: readonly unknown[]) =>
  Stream.fromIterable([
    encoder.encode("[\n"),
    ...items.map((item, position) =>
      encoder.encode(`${position === 0 ? "" : ",\n"}${JSON.stringify(item)}`)
    ),
    encoder.encode("\n]\n"),
  ]);

const toConfirmPageFromEmailLink = (
  request: HttpServerRequest.HttpServerRequest
) =>
  Effect.succeed(
    HttpServerResponse.empty({
      headers: {
        location: `/tokenmaxx/confirm${new URL(request.url, "https://ratstack.sh").search}`,
      },
      status: 308,
    })
  );

const notFound = HttpServerResponse.text("Not found.\n", {
  contentType: "text/plain; charset=utf-8",
  status: 404,
});

const operatorHeaders = {
  "cache-control": "no-store",
  "x-robots-tag": "noindex",
} as const;

export const interestRoutes = (options: InterestOptions) => {
  const gate = gateFor(options.rateLimits);

  const guarded = Effect.fnUntraced(
    function* guarded<E, R>(
      request: HttpServerRequest.HttpServerRequest,
      respond: () => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
    ) {
      const { operatorToken } = options;

      if (operatorToken === undefined) {
        return notFound;
      }

      if (!(yield* digestsMatch(bearerOf(request), operatorToken))) {
        return HttpServerResponse.text("Unauthorized.\n", {
          contentType: "text/plain; charset=utf-8",
          headers: { "www-authenticate": "Bearer" },
          status: 401,
        });
      }

      return yield* respond();
    },
    Effect.provideContext(options.services),
    (_) => Effect.orDie(_)
  );

  const apiRoutes = HttpApiBuilder.layer(interestApi.api).pipe(
    Layer.provide(interestApi.layer),
    Layer.provide(gate),
    Layer.provide(Layer.succeedContext(options.services)),
    Layer.provide(AlchemyHttp.Platform)
  );

  const formRoutes = Layer.mergeAll(
    HttpRouter.add("GET", "/confirm", toConfirmPageFromEmailLink),
    HttpRouter.add("POST", "/confirm", toConfirmPageFromEmailLink),
    HttpRouter.add("GET", "/tokenmaxx/confirm", (request) =>
      Effect.gen(function* promptConfirm() {
        const mode = yield* InterestMode;

        if (mode === "capture") {
          return yield* invalidLink(originOf(request));
        }

        const token =
          new URL(request.url, "https://ratstack.sh").searchParams.get(
            "token"
          ) ?? "";

        if (mode === "drovr") {
          const state = yield* (yield* SubscriberConfirm).state(token);

          if (state === "pending") {
            return yield* confirmPage(originOf(request), token);
          }

          return yield* pageForOutcome(originOf(request), state);
        }

        const tokens = yield* InterestTokens;
        const now = yield* Clock.currentTimeMillis;

        return yield* tokens.verify(token, now).pipe(
          Effect.matchEffect({
            onFailure: (failure) =>
              resultPage(originOf(request), {
                heading:
                  failure.reason === "expired"
                    ? "This link has expired"
                    : "This link isn't valid",
                link: signupLink,
                message: refusalMessage(
                  failure.reason === "expired" ? "expired" : "invalid"
                ),
                status: 410,
              }),
            onSuccess: () => confirmPage(originOf(request), token),
          })
        );
      }).pipe(Effect.provideContext(options.services), Effect.orDie)
    ),
    HttpRouter.add("POST", "/tokenmaxx/confirm", (request) =>
      Effect.gen(function* confirmAddress() {
        const mode = yield* InterestMode;

        if (mode === "capture") {
          return yield* invalidLink(originOf(request));
        }

        const params = yield* request.urlParamsBody;

        if (mode === "drovr") {
          const outcome = yield* (yield* SubscriberConfirm).confirm(
            formValue(params, "token") ?? ""
          );

          return yield* pageForOutcome(originOf(request), outcome);
        }

        const answered = yield* confirmInterest
          .handler({ token: formValue(params, "token") ?? "" })
          .pipe(
            Effect.match({
              onFailure: (failure) => ({
                heading:
                  failure.reason === "expired"
                    ? "This link has expired"
                    : "This link isn't valid",
                link: signupLink,
                message: failure.message,
                status: 410,
              }),
              onSuccess: ({ message }) => ({
                heading: "You're confirmed",
                link: { href: "/", label: "Return to ratstack.sh" },
                message,
                status: 200,
              }),
            }),
            Effect.provide(requestFor(request)),
            Effect.provideContext(options.services)
          );

        return yield* resultPage(originOf(request), {
          ...answered,
          path: new URL(request.url, "https://ratstack.sh").pathname,
        });
      }).pipe(Effect.provideContext(options.services), Effect.orDie)
    ),
    HttpRouter.add("GET", "/operator/interest", (request) =>
      guarded(request, () =>
        Effect.gen(function* readInterest() {
          const directory = yield* InterestDirectory;

          return HttpServerResponse.jsonUnsafe(yield* directory.summary, {
            headers: operatorHeaders,
          });
        })
      )
    ),
    HttpRouter.add("GET", "/operator/interest/applications", (request) =>
      guarded(request, () =>
        Effect.gen(function* readApplications() {
          const params = new URL(request.url, "https://ratstack.sh")
            .searchParams;

          const submissionId = params.get("submissionId");

          const input = yield* Schema.decodeEffect(
            intakeApplicationsContract.input
          )(submissionId === null ? {} : { submissionId }).pipe(Effect.option);

          if (Option.isNone(input) || params.has("objectId")) {
            return HttpServerResponse.text("Bad request.\n", {
              headers: operatorHeaders,
              status: 400,
            });
          }

          if (options.applications === undefined) {
            return HttpServerResponse.text("Applications unavailable.\n", {
              headers: operatorHeaders,
              status: 503,
            });
          }

          return yield* intakeApplications.handler(input.value).pipe(
            Effect.provideService(IntakeApplications, options.applications),
            Effect.match({
              onFailure: () =>
                HttpServerResponse.text("Applications unavailable.\n", {
                  headers: operatorHeaders,
                  status: 503,
                }),
              onSuccess: (applications) =>
                HttpServerResponse.jsonUnsafe(applications, {
                  headers: operatorHeaders,
                }),
            })
          );
        })
      ).pipe(
        Effect.map(HttpServerResponse.setHeaders(operatorHeaders)),
        Effect.withTracerEnabled(false),
        Effect.provide(Logger.layer([]))
      )
    ),
    HttpRouter.add("POST", "/operator/interest/applications/erase", (request) =>
      guarded(request, () =>
        Effect.gen(function* eraseApplications() {
          const input = yield* request.json.pipe(
            Effect.flatMap(
              Schema.decodeUnknownEffect(intakeEraseContract.input)
            ),
            Effect.option
          );

          if (Option.isNone(input)) {
            return HttpServerResponse.text("Bad request.\n", {
              headers: operatorHeaders,
              status: 400,
            });
          }

          if (options.erasure === undefined) {
            return HttpServerResponse.text("Applications unavailable.\n", {
              headers: operatorHeaders,
              status: 503,
            });
          }

          return yield* intakeErase.handler(input.value).pipe(
            Effect.provideService(IntakeErasure, options.erasure),
            Effect.match({
              onFailure: () =>
                HttpServerResponse.text("Applications unavailable.\n", {
                  headers: operatorHeaders,
                  status: 503,
                }),
              onSuccess: (counts) =>
                HttpServerResponse.jsonUnsafe(counts, {
                  headers: operatorHeaders,
                }),
            })
          );
        })
      ).pipe(
        Effect.map(HttpServerResponse.setHeaders(operatorHeaders)),
        Effect.withTracerEnabled(false),
        Effect.provide(Logger.layer([]))
      )
    ),
    HttpRouter.add(
      "POST",
      "/operator/interest/applications/redeliver",
      (request) =>
        guarded(request, () =>
          Effect.gen(function* redeliverApplications() {
            const input = yield* request.json.pipe(
              Effect.flatMap(
                Schema.decodeUnknownEffect(intakeRedeliverContract.input)
              ),
              Effect.option
            );

            if (Option.isNone(input)) {
              return HttpServerResponse.text("Bad request.\n", {
                headers: operatorHeaders,
                status: 400,
              });
            }

            if (options.redelivery === undefined) {
              return HttpServerResponse.text("Applications unavailable.\n", {
                headers: operatorHeaders,
                status: 503,
              });
            }

            return yield* intakeRedeliver.handler(input.value).pipe(
              Effect.provideService(IntakeRedeliver, options.redelivery),
              Effect.match({
                onFailure: () =>
                  HttpServerResponse.text("Applications unavailable.\n", {
                    headers: operatorHeaders,
                    status: 503,
                  }),
                onSuccess: (result) =>
                  HttpServerResponse.jsonUnsafe(result, {
                    headers: operatorHeaders,
                  }),
              })
            );
          })
        ).pipe(
          Effect.map(HttpServerResponse.setHeaders(operatorHeaders)),
          Effect.withTracerEnabled(false),
          Effect.provide(Logger.layer([]))
        )
    ),
    HttpRouter.add(
      "POST",
      "/operator/interest/applications/retention-backfill",
      (request) =>
        guarded(request, () =>
          Effect.gen(function* backfillRetention() {
            const input = yield* request.json.pipe(
              Effect.flatMap(
                Schema.decodeUnknownEffect(joinRetentionBackfillContract.input)
              ),
              Effect.option
            );

            if (Option.isNone(input)) {
              return HttpServerResponse.text("Bad request.\n", {
                headers: operatorHeaders,
                status: 400,
              });
            }

            if (options.backfill === undefined) {
              return HttpServerResponse.jsonUnsafe(
                {
                  error: "applications_unavailable",
                  ...retentionDiagnostic(
                    "route_not_configured",
                    null,
                    Cause.fail("not_configured")
                  ),
                },
                { headers: operatorHeaders, status: 503 }
              );
            }

            const counts = yield* joinRetentionBackfill
              .handler(input.value)
              .pipe(
                Effect.provideService(JoinRetentionBackfill, options.backfill)
              );

            return HttpServerResponse.jsonUnsafe(counts, {
              headers: operatorHeaders,
            });
          }).pipe(
            Effect.catchTag("JoinRetentionBackfillUnavailable", (failure) =>
              Effect.succeed(
                HttpServerResponse.jsonUnsafe(
                  {
                    error: "applications_unavailable",
                    ...(failure.diagnostic ??
                      retentionDiagnostic(
                        "route_unavailable",
                        null,
                        Cause.fail(failure)
                      )),
                  },
                  { headers: operatorHeaders, status: 503 }
                )
              )
            ),
            Effect.catchCause((cause) =>
              Effect.succeed(
                HttpServerResponse.jsonUnsafe(
                  {
                    error: "applications_unavailable",
                    ...retentionDiagnostic("route_defect", null, cause),
                  },
                  { headers: operatorHeaders, status: 503 }
                )
              )
            )
          )
        ).pipe(
          Effect.map(HttpServerResponse.setHeaders(operatorHeaders)),
          Effect.withTracerEnabled(false),
          Effect.provide(Logger.layer([]))
        )
    ),
    HttpRouter.add("GET", "/operator/interest/captures", (request) =>
      guarded(request, () =>
        Effect.gen(function* exportCaptures() {
          const directory = yield* InterestDirectory;
          const records = yield* directory.captures;

          return HttpServerResponse.stream(
            jsonArrayStream(
              records.flatMap(({ address, capture }) =>
                capture === undefined
                  ? []
                  : [
                      {
                        address,
                        capturedAt: capture.capturedAt,
                        consentVersion: capture.consentVersion,
                        ipHash: capture.ipHash,
                        submissionId: capture.submissionId,
                        uaHash: capture.uaHash,
                      },
                    ]
              )
            ),
            {
              contentType: "application/json; charset=utf-8",
              headers: operatorHeaders,
            }
          );
        })
      )
    ),
    HttpRouter.add("POST", "/operator/interest/delete", (request) =>
      guarded(request, () =>
        Effect.gen(function* deleteCaptures() {
          const body = yield* request.json.pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(DeleteBody)),
            Effect.option
          );

          if (Option.isNone(body)) {
            return HttpServerResponse.text("Bad request.\n", {
              contentType: "text/plain; charset=utf-8",
              status: 400,
            });
          }

          const directory = yield* InterestDirectory;

          return HttpServerResponse.jsonUnsafe(
            yield* directory.remove(body.value),
            { headers: operatorHeaders }
          );
        })
      )
    )
  );

  return Layer.mergeAll(apiRoutes, formRoutes);
};
