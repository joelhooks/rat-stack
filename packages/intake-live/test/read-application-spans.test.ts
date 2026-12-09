import { expect, it } from "@effect/vitest";
import { Effect, Tracer } from "effect";

import { unsealApplication } from "../src/read-application.js";

it.effect(
  "unsealing an application opens no span when called directly under a live tracer",
  () =>
    Effect.gen(function* directUnseal() {
      const spans: string[] = [];

      const failure = yield* unsealApplication(
        [{ id: "synthetic-row", sealed: "not sealed json" }],
        "synthetic-key"
      ).pipe(
        Effect.flip,
        Effect.provideService(
          Tracer.Tracer,
          Tracer.make({
            span: (options) => {
              spans.push(options.name);

              return new Tracer.NativeSpan(options);
            },
          })
        )
      );

      expect(failure._tag).toBe("IntakeApplicationsUnavailable");
      expect(spans).toEqual([]);
    })
);
