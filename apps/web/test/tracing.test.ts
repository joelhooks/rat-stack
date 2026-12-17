import { expect, it } from "@effect/vitest";
import { Effect, Schema, Tracer } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { websiteTelemetryFor } from "../src/server/website-bindings.js";

it.effect.prop(
  "Website enables a fresh native tracer only for its explicit flag",
  { enabled: Arbitrary.schema(Schema.Boolean) },
  ({ enabled }) =>
    Effect.gen(function* websiteTraceSelection() {
      const defaultTracer = yield* Tracer.Tracer;

      const environment = {
        TRACES_ENABLED: enabled ? "true" : "false",
      } satisfies Parameters<typeof websiteTelemetryFor>[0];

      const first = yield* Tracer.Tracer.pipe(
        Effect.provide(websiteTelemetryFor(environment))
      );

      const second = yield* Tracer.Tracer.pipe(
        Effect.provide(websiteTelemetryFor(environment))
      );

      if (enabled) {
        expect(first).not.toBe(defaultTracer);
        expect(first).not.toBe(second);
      } else {
        expect(first).toBe(defaultTracer);
        expect(second).toBe(defaultTracer);
      }
    })
);
