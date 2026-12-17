import { Effect, Layer, References } from "effect";
import type * as Cause from "effect/Cause";
import * as SecureRandom from "effect/crypto/SecureRandom";

export const privateObservability = {
  enabled: true,
  logs: { enabled: true, invocationLogs: false },
  traces: { enabled: false },
};

export const silentObservability = {
  ...privateObservability,
  enabled: false,
  logs: { enabled: false, invocationLogs: false },
};

export const traceSettings = Effect.succeed({
  enabled: false,
  headSamplingRate: 0,
});

export const traceObservability = (
  _settings: Effect.Success<typeof traceSettings>
) => privateObservability;

export const privateTelemetry = Layer.succeed(References.TracerEnabled, false);

export const privateNativeTracerLayer = privateTelemetry;

export const logRequestIncident = Effect.fnUntraced(
  function* logRequestIncident(
    _cause: Cause.Cause<unknown>,
    _boundary: "content" | "fetch" | "response-body" | "initialization",
    incidentId?: string
  ) {
    const crypto = yield* SecureRandom.SecureRandom;

    return incidentId ?? (yield* crypto.uuidV4());
  }
);

export const observeRequestLog = <A, E, R>(app: Effect.Effect<A, E, R>) => app;

export const observeRequestIncidents = <A, E, R>(app: Effect.Effect<A, E, R>) =>
  app.pipe(Effect.withTracerEnabled(false));
