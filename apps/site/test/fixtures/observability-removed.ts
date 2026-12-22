import { expect, it } from "@effect/vitest";
import { webCryptoLayer } from "@rat-stack/core/web-crypto";
import { ConfigProvider, Effect, Layer, Logger, Tracer } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import {
  observeRequestIncidents,
  observeRequestLog,
  traceObservability,
  traceSettings,
} from "../../src/observability.js";

const privateMessage = "synthetic-private-failure";

const request = HttpServerRequest.fromWeb(
  new Request("https://ratstack.sh/private?token=synthetic-private-token")
);

it.effect("removed telemetry ignores the trace settings", () =>
  Effect.gen(function* checkTraceSettings() {
    const settings = yield* traceSettings;

    expect(settings.enabled).toBe(false);
    expect(traceObservability(settings)).toMatchObject({
      logs: { enabled: true, invocationLogs: false },
      traces: { enabled: false },
    });
  }).pipe(
    Effect.provide(
      ConfigProvider.layer(
        ConfigProvider.fromUnknown({
          TRACES_ENABLED: "true",
          TRACES_HEAD_SAMPLING_RATE: "1",
        })
      )
    )
  )
);

it.effect(
  "a failed request still gets an opaque response with no log line or span",
  () =>
    Effect.gen(function* checkFailedRequest() {
      const logs: unknown[] = [];
      const spans: string[] = [];

      const response = yield* observeRequestLog(
        observeRequestIncidents(
          HttpServerRequest.HttpServerRequest.pipe(
            Effect.andThen(Effect.die(new Error(privateMessage))),
            Effect.as(HttpServerResponse.empty()),
            Effect.withSpan("private.request")
          )
        )
      ).pipe(
        Effect.map(HttpServerResponse.toWeb),
        Effect.provideService(HttpServerRequest.HttpServerRequest, request),
        Effect.provide(
          Layer.mergeAll(
            webCryptoLayer,
            Logger.layer([Logger.make(({ message }) => logs.push(message))]),
            Layer.succeed(
              Tracer.Tracer,
              Tracer.make({
                span: (options) => {
                  spans.push(options.name);

                  return new Tracer.NativeSpan(options);
                },
              })
            )
          )
        )
      );

      const body = yield* Effect.promise(() => response.text());

      expect(response.status).toBe(500);
      expect(body).not.toContain(privateMessage);
      expect(logs).toEqual([]);
      expect(spans).toEqual([]);
    })
);
