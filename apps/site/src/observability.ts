import * as Cloudflare from "@alchemy.run/cloudflare";
import type { WorkerObservability } from "@alchemy.run/cloudflare/Workers";
import { CurrentRuntimeContext } from "alchemy/RuntimeContext";
import { Config, Effect, Layer, Schema, Tracer } from "effect";

import { privateTracer } from "./native-tracer.js";

export {
  nativeTracerLayerFor,
  privateNativeTracerLayer,
  privateTracer,
} from "./native-tracer.js";

export const privateObservability = {
  enabled: true,
  logs: { enabled: true, invocationLogs: false },
  traces: { enabled: false },
} satisfies WorkerObservability;

export const silentObservability = {
  ...privateObservability,
  enabled: false,
  logs: { enabled: false, invocationLogs: false },
} satisfies WorkerObservability;

export const traceSettings = Config.all({
  enabled: Config.Boolean("TRACES_ENABLED").pipe(Config.withDefault(false)),
  headSamplingRate: Config.schema(
    Schema.Finite.check(Schema.isBetween({ maximum: 1, minimum: 0 })),
    "TRACES_HEAD_SAMPLING_RATE"
  ).pipe(Config.withDefault(0.01)),
});

export type TraceSettings = Config.Success<typeof traceSettings>;

export const traceObservability = (
  settings: TraceSettings
): WorkerObservability =>
  settings.enabled
    ? {
        ...privateObservability,
        traces: { enabled: true, headSamplingRate: settings.headSamplingRate },
      }
    : privateObservability;

const privateTracerLayer = Layer.effect(
  Tracer.Tracer,
  Effect.gen(function* makePrivateTracer() {
    return privateTracer(yield* Tracer.Tracer);
  })
);

export const privateTelemetry = Layer.unwrap(
  traceSettings.pipe(
    Effect.orDie,
    Effect.map((settings) =>
      settings.enabled
        ? Layer.effectDiscard(
            Effect.gen(function* registerPrivateTelemetry() {
              yield* Layer.build(
                Cloudflare.Telemetry({
                  enabled: true,
                  headSamplingRate: settings.headSamplingRate,
                })
              );
              const runtime = yield* CurrentRuntimeContext;

              if (runtime?.telemetry !== undefined) {
                // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- Alchemy erases requirements in its per-event exporter registry; WorkerBridge supplies them.
                runtime.telemetry = privateTracerLayer.pipe(
                  // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- The SDK-erased registered exporter is rebuilt by WorkerBridge inside each event scope.
                  Layer.provide(runtime.telemetry)
                );
              }
            })
          )
        : Layer.empty
    )
  )
);
