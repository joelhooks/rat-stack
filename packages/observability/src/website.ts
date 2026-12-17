import type { WorkerObservability } from "@alchemy.run/cloudflare/Workers";
import { privateObservability } from "@rat-stack/core/observability-off";
import { Config, Schema } from "effect";

export { privateNativeTracerLayer } from "./native-tracer.js";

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
