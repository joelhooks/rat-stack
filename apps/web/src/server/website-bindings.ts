import { Context, Effect, Layer, Option, Predicate, Schema } from "effect";

import { privateNativeTracerLayer } from "../../../site/src/native-tracer.js";
import type { BackendFetch } from "./rpc.js";
import {
  BindingFailure,
  WebsiteBindingError,
} from "./website-binding-error.js";

const WebsiteEnvironment = Schema.Struct({
  BACKEND: Schema.declare<{ readonly fetch: BackendFetch }>(
    (input): input is { readonly fetch: BackendFetch } =>
      Predicate.isObject(input) &&
      Predicate.hasProperty(input, "fetch") &&
      Predicate.isFunction(input.fetch)
  ),
  PREVIEW_COMMIT: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u))
  ),
  TRACES_ENABLED: Schema.optionalKey(Schema.Literals(["true", "false"])),
});

const importRuntime = Effect.tryPromise({
  catch: (cause) =>
    new WebsiteBindingError({
      cause,
      reason: BindingFailure.cases.MissingRuntime.make({}),
    }),
  try: () => import("cloudflare:workers"),
});

const runtimeEnvironment = Effect.gen(function* runtimeEnvironment() {
  const { env } = yield* importRuntime;

  return yield* Schema.decodeEffect(WebsiteEnvironment)(env).pipe(
    Effect.mapError(
      (cause) =>
        new WebsiteBindingError({
          cause,
          reason: BindingFailure.cases.InvalidEnvironment.make({}),
        })
    )
  );
});

const WebsiteTraceEnvironment = Schema.Struct({
  TRACES_ENABLED: WebsiteEnvironment.fields.TRACES_ENABLED,
});

export const websiteTelemetryFor = (
  environment: typeof WebsiteTraceEnvironment.Type
) =>
  environment.TRACES_ENABLED === "true"
    ? privateNativeTracerLayer
    : Layer.empty;

export const websiteTelemetry = Layer.unwrap(
  importRuntime.pipe(
    Effect.option,
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(Layer.empty),
        onSome: ({ env }) =>
          Schema.decodeUnknownEffect(WebsiteTraceEnvironment)(env).pipe(
            Effect.orDie,
            Effect.map(websiteTelemetryFor)
          ),
      })
    )
  )
);

export class WebsiteBindings extends Context.Service<
  WebsiteBindings,
  {
    readonly forward: (
      request: Request
    ) => Effect.Effect<Response, WebsiteBindingError>;
    readonly previewCommit: Effect.Effect<
      Option.Option<string>,
      WebsiteBindingError
    >;
  }
>()("@rat-stack/web/server/website-bindings/WebsiteBindings", {
  make: Effect.succeed({
    forward: Effect.fn("WebsiteBindings.forward")(function* forward(
      request: Request
    ) {
      const bindings = yield* runtimeEnvironment;

      return yield* Effect.tryPromise({
        catch: (cause) =>
          new WebsiteBindingError({
            cause,
            reason: BindingFailure.cases.ForwardFailed.make({}),
          }),
        try: () => bindings.BACKEND.fetch(request),
      });
    }),
    previewCommit: runtimeEnvironment.pipe(
      Effect.map((bindings) => Option.fromNullishOr(bindings.PREVIEW_COMMIT))
    ),
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);

  static readonly testLayer = (service: WebsiteBindings["Service"]) =>
    Layer.succeed(this, service);
}
