import { EventSink, RawEventSchema } from "@rat-stack/core/event-sink";
import type { RequestCaptureSettings } from "@rat-stack/core/request-capture";
import { isGeoLabel } from "@rat-stack/core/request-geo";
import { webCryptoLayer } from "@rat-stack/core/web-crypto";
import { Clock, DateTime, Effect, Schema } from "effect";
import type { Context } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import {
  capturedQuery,
  referrerOf,
  withoutUndefined,
} from "./request-facts.js";
import { requestGeoOf } from "./request-geo.js";
import { RequestBodySchema } from "./schemas.js";
import { VisitorSalt } from "./visitor-salt.js";
import { VISITOR_COOKIE, ipHashOf, resolveVisitor } from "./visitor.js";

export type CaptureOptions<RB> = RequestCaptureSettings<RB>;

const VISITOR_COOKIE_MAX_AGE = "400 days";

const isHtml = (response: HttpServerResponse.HttpServerResponse) =>
  (response.headers["content-type"] ?? "").startsWith("text/html");

const decodeRequestBody = Schema.decodeUnknownEffect(RequestBodySchema);

const encodeRequestBody = Schema.encodeEffect(RequestBodySchema);

const decodeRawEvent = Schema.decodeUnknownEffect(RawEventSchema);

const recordRequest = <RB>(
  options: CaptureOptions<RB>,
  request: HttpServerRequest.HttpServerRequest,
  response: HttpServerResponse.HttpServerResponse,
  startedAt: number,
  finishedAt: number
) =>
  Effect.gen(function* recordRequestEvent() {
    const sink = yield* EventSink;
    const salt = yield* (yield* VisitorSalt).salt;
    const crypto = yield* SecureRandom.SecureRandom;
    const { headers } = request;
    const ip = headers["cf-connecting-ip"];
    const userAgent = headers["user-agent"];
    const receivedAt = DateTime.formatIso(DateTime.makeUnsafe(startedAt));
    const url = new URL(request.url, "https://localhost");
    const country = headers["cf-ipcountry"];

    const geo = requestGeoOf(request, {
      captureCity: options.captureCity === true,
    });

    const day = receivedAt.slice(0, 10);

    const visitor = yield* resolveVisitor({
      cookie: request.cookies[VISITOR_COOKIE],
      day,
      ip,
      mode: options.identityMode,
      salt,
      userAgent,
    });

    const body = yield* decodeRequestBody(
      withoutUndefined({
        accept: headers.accept,
        contentType: response.headers["content-type"],
        durationMs: finishedAt - startedAt,
        method: request.method,
        path: url.pathname,
        query: capturedQuery(url.searchParams),
        referrer: referrerOf(headers.referer),
        signedAgent: headers["signature-agent"] !== undefined,
        status: response.status,
        type: "request",
      })
    );

    const event = yield* decodeRawEvent({
      anonymousId: visitor.anonymousId,
      body: yield* encodeRequestBody(body),
      identityMode: options.identityMode,
      messageId: yield* crypto.uuidV7(),
      server: withoutUndefined({
        ...geo,
        country: isGeoLabel(country) ? country : geo.country,
        host: headers.host ?? url.host,
        ipHash:
          ip === undefined
            ? undefined
            : yield* ipHashOf({ day, ip, mode: options.identityMode, salt }),
        receivedAt,
        userAgent,
      }),
      source: "worker",
      v: 1,
    });

    yield* options.runInBackground(
      sink.send([event]).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("event sink rejected a request event", error)
        ),
        Effect.ignore
      )
    );

    return visitor.issueCookie && isHtml(response)
      ? yield* HttpServerResponse.setCookie(
          response,
          VISITOR_COOKIE,
          visitor.anonymousId,
          {
            httpOnly: true,
            maxAge: VISITOR_COOKIE_MAX_AGE,
            path: "/",
            sameSite: "lax",
            secure: true,
          }
        )
      : response;
  }).pipe(Effect.provide(webCryptoLayer));

export const UNCAPTURED_PATHS: ReadonlySet<string> = new Set([
  "/swag",
  "/api/requestSwag",
  "/api/swagRequest",
]);

export const UNCAPTURED_MCP_TOOLS: ReadonlySet<string> = new Set([
  "requestSwag",
  "swagRequest",
]);

const isUncaptured = (request: HttpServerRequest.HttpServerRequest) => {
  const { pathname } = new URL(request.url, "https://localhost");
  const tool = request.headers["mcp-name"];

  return (
    pathname.startsWith("/operator/interest") ||
    UNCAPTURED_PATHS.has(pathname) ||
    (pathname === "/mcp" &&
      tool !== undefined &&
      UNCAPTURED_MCP_TOOLS.has(tool))
  );
};

export const withEventCapture =
  <RB>(options: CaptureOptions<RB>) =>
  <E, R>(app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
    Effect.gen(function* captureRequest() {
      const request = yield* HttpServerRequest.HttpServerRequest;

      if (isUncaptured(request)) {
        return yield* app;
      }

      const startedAt = yield* Clock.currentTimeMillis;
      const response = yield* app;
      const finishedAt = yield* Clock.currentTimeMillis;

      return yield* recordRequest(
        options,
        request,
        response,
        startedAt,
        finishedAt
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("event capture failed", cause).pipe(
            Effect.as(response)
          )
        )
      );
    });

export const captureWith =
  (services: Context.Context<VisitorSalt>) =>
  <RB>(options: CaptureOptions<RB>) =>
  <E, R>(app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
    withEventCapture(options)(app).pipe(Effect.provideContext(services));
