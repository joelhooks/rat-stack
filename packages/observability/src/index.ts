import * as Cloudflare from "@alchemy.run/cloudflare";
import { CurrentRuntimeContext } from "alchemy/RuntimeContext";
import { Effect, Layer, Tracer } from "effect";

import { privateTracer } from "./native-tracer.js";
import { traceSettings } from "./website.js";

export {
  nativeTracerLayerFromModule,
  nativeTracerLayerFor,
  privateNativeTracerLayer,
  privateTracer,
} from "./native-tracer.js";

export {
  privateObservability,
  silentObservability,
} from "@rat-stack/core/observability-off";

export { traceSettings, traceObservability } from "./website.js";

export type { TraceSettings } from "./website.js";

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

export { requestIncidents } from "./request-incidents.js";

export { observeRequestLog } from "./request-log.js";
