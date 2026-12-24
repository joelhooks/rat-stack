import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect, it } from "@effect/vitest";
import { Stack, Stage } from "alchemy";
import { AlchemyContext } from "alchemy/AlchemyContext";
import { collection } from "alchemy/Provider";
import { inMemoryState } from "alchemy/State";
import { Effect, Layer, Redacted, Schema } from "effect";
import { afterAll, vi } from "vitest";

import { IntakeBasin } from "../src/intake-basin.js";

afterAll(() => vi.unstubAllEnvs());

const decodeCatalog = Schema.decodeUnknownEffect(
  Schema.Struct({ token: Schema.Redacted(Schema.String) })
);

it.effect(
  "intake cleans up on the token it names and never on the events token",
  () =>
    Effect.gen(function* declareIntake() {
      vi.stubEnv("EVENTS_SINK_TOKEN", "fake-sink-token");
      vi.stubEnv("EVENTS_CATALOG_TOKEN", "fake-events-bucket-token");
      vi.stubEnv("INTAKE_CATALOG_TOKEN", "fake-intake-bucket-token");

      for (const { catalogTokenVariable, expected } of [
        { catalogTokenVariable: undefined, expected: "fake-sink-token" },
        {
          catalogTokenVariable: "INTAKE_CATALOG_TOKEN",
          expected: "fake-intake-bucket-token",
        },
      ]) {
        const stack = yield* Stack(
          "IntakeCatalogToken",
          {
            providers: Layer.effect(Cloudflare.Providers, collection([])),
            state: inMemoryState(),
          },
          Cloudflare.Worker(
            "IntakeHost",
            { main: import.meta.filename },
            Effect.gen(function* host() {
              yield* Layer.build(
                IntakeBasin({ catalogTokenVariable, name: "Intake" })
              );

              return {};
            })
          )
        );

        const catalog = yield* decodeCatalog(
          stack.resources.IntakeCatalog?.Props
        );

        expect(Redacted.value(catalog.token)).toBe(expected);
      }
    }).pipe(
      Effect.provideService(Stage, "test"),
      Effect.provideService(AlchemyContext, {
        adopt: false,
        dev: false,
        dotAlchemy: ".alchemy",
      }),
      Effect.scoped
    )
);
