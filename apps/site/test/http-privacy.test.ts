import { makeRequestEffect as untypedRequestEffect } from "@alchemy.run/cloudflare/Workers";
import { expect, it } from "@effect/vitest";
import { observeRequestLog } from "@rat-stack/core/observability-off";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { buildEventTelemetry } from "alchemy/Telemetry";
import {
  Context,
  Effect,
  Layer,
  Logger,
  Option,
  Predicate,
  Schema,
  Tracer,
} from "effect";
import type { Scope } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import { privateHttpResponse } from "../src/http-privacy.js";
import { outerHttpPrivacyRegistration } from "../src/outer-http-privacy.js";

type ScopedHandledEffect = Effect.Effect<unknown, never, Scope.Scope>;

type NativeRequestBridge = (
  request: Request,
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse>
) => ScopedHandledEffect;

const requestBridge = Schema.decodeUnknownSync(
  Schema.declare<NativeRequestBridge>((input): input is NativeRequestBridge =>
    Predicate.isFunction(input)
  )
)(untypedRequestEffect);

const HandledResponseEffect = Schema.declare<ScopedHandledEffect>(
  (input): input is ScopedHandledEffect => Effect.isEffect(input)
);

const makeRequestEffect = (
  request: Request,
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse>
) =>
  Schema.decodeEffect(HandledResponseEffect)(
    requestBridge(request, handler)
  ).pipe(
    Effect.flatten,
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.instanceOf(Response)))
  );

it.effect(
  "the real Alchemy outer bridge exports normal spans but no sensitive request URL",
  () =>
    Effect.gen(function* exportedPrivacy() {
      const exported: Tracer.NativeSpan[] = [];

      const tracer = Tracer.make({
        span: (options) => {
          const span = new Tracer.NativeSpan(options);
          const end = span.end.bind(span);

          span.end = (time, exit) => {
            end(time, exit);
            exported.push(span);
          };

          return span;
        },
      });

      const runtime = RuntimeContext.of({
        Type: "worker",
        env: {},
        // @effect-diagnostics-next-line effectFnOpportunity:off -- RuntimeContext.get is generic over the stored value; Effect.fn would erase it.
        get: <Value>() =>
          Effect.succeed(Option.getOrUndefined(Option.none<Value>())),
        id: "privacy-test",
        set: Effect.fn("RuntimeContext.set")((id: string) =>
          Effect.succeed(id)
        ),
        telemetry: Layer.succeed(Tracer.Tracer, tracer),
      });

      yield* Layer.build(outerHttpPrivacyRegistration).pipe(
        Effect.provideService(RuntimeContext, runtime)
      );

      const scope = yield* Effect.scope;

      const services = yield* buildEventTelemetry(
        Context.empty(),
        scope,
        runtime.telemetry,
        Layer.empty
      );

      const handler = Effect.succeed(HttpServerResponse.text("done"));
      const normal = "https://ratstack.sh/normal?utm_source=mail";

      yield* makeRequestEffect(
        new Request(normal, {
          headers: { host: "ratstack.sh", "x-forwarded-proto": "https" },
        }),
        handler
      ).pipe(Effect.provideContext(services));
      yield* Effect.yieldNow;
      expect(exported).toHaveLength(1);
      expect(exported[0]?.attributes.get("url.full")).toBe(normal);
      expect(exported[0]?.attributes.get("url.query")).toBe("utm_source=mail");
      exported.length = 0;

      for (const target of [
        "/operator/interest/applications",
        "/operator/interest/applications/erase",
        "/operator/interest/applications?submissionId=private-submission-reference",
        "/tokenmaxx/unsubscribe",
        "/tokenmaxx/unsubscribe?t=private-unsubscribe-value",
        "/normal?t=private-t-value",
        "/normal?token=private-token-value",
        "/normal?ticket=private-ticket-value",
        "/normal?TOKEN=private-uppercase-value",
        "/normal?%74icket=private-encoded-key-value",
        "/auth/get-session",
        "/auth/device/approve",
        "/api/learnFeedbackStart",
        "/api/learnFeedbackPoll",
        "/api/learnFeedback",
        "/swag",
        "/api/requestSwag",
        "/api/swagRequest",
        "/learn/approve?user_code=ABCD1234",
        "/normal?user_code=ABCD1234",
      ]) {
        const response = yield* makeRequestEffect(
          new Request(`https://ratstack.sh${target}`),
          handler
        ).pipe(Effect.provideContext(services));

        yield* Effect.yieldNow;
        expect(response.status).toBe(200);
        expect(exported).toEqual([]);
      }
    }).pipe(Effect.scoped)
);

it.effect(
  "observability-off contains request defects without logging or tracing customer data",
  () =>
    Effect.gen(function* privateFailure() {
      const logs: unknown[] = [];
      const spans: string[] = [];

      const tracer = Tracer.make({
        span(options) {
          spans.push(options.name);

          return new Tracer.NativeSpan(options);
        },
      });

      const request = HttpServerRequest.fromWeb(
        new Request("https://example.test/private?token=secret", {
          headers: { "x-customer": "private-value" },
        })
      );

      const app = HttpServerRequest.HttpServerRequest.pipe(
        Effect.flatMap((incoming) =>
          Effect.die(new Error(incoming.url + incoming.headers["x-customer"]))
        ),
        Effect.withSpan("request")
      );

      const response = yield* app.pipe(
        privateHttpResponse,
        observeRequestLog,
        Effect.provideService(HttpServerRequest.HttpServerRequest, request),
        Effect.provideService(Tracer.Tracer, tracer),
        Effect.provide(
          Logger.layer([Logger.make(({ message }) => logs.push(message))])
        ),
        Effect.map(HttpServerResponse.toWeb)
      );

      expect(response.status).toBe(500);
      expect(yield* Effect.promise(() => response.text())).toBe("");
      expect(logs).toEqual([]);
      expect(spans).toEqual([]);
    })
);
