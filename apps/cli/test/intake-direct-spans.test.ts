import { expect, it } from "@effect/vitest";
import {
  IntakeApplications,
  IntakeErasure,
  IntakeRedeliver,
} from "@rat-stack/core/join-interest";
import { ConfigProvider, Effect, Layer, Tracer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { remoteIntakeErasureLayer } from "../src/intake-erase.js";
import { remoteIntakeRedeliveryLayer } from "../src/intake-redeliver.js";
import { remoteIntakeApplicationsLayer } from "../src/intake.js";

const baseUrl = "https://operator.example.test";

const operatorEnvironment = Layer.mergeAll(
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          Response.json({ email: "synthetic@example.test" }, { status: 500 })
        )
      )
    )
  ),
  ConfigProvider.layer(
    ConfigProvider.fromUnknown({
      INTEREST_OPERATOR_TOKEN: "synthetic-operator-token",
    })
  )
);

it.effect(
  "operator intake services open no span when called directly under a live tracer",
  () =>
    Effect.gen(function* directOperatorCalls() {
      const spans: string[] = [];

      const tracer = Tracer.make({
        span: (options) => {
          spans.push(options.name);

          return new Tracer.NativeSpan(options);
        },
      });

      const services = yield* Layer.build(
        Layer.mergeAll(
          remoteIntakeApplicationsLayer(baseUrl),
          remoteIntakeErasureLayer(baseUrl),
          remoteIntakeRedeliveryLayer(baseUrl)
        ).pipe(Layer.provide(operatorEnvironment))
      );

      const calls = Effect.gen(function* callEach() {
        const reader = yield* IntakeApplications;
        const eraser = yield* IntakeErasure;
        const redeliverer = yield* IntakeRedeliver;

        yield* Effect.flip(reader.list("synthetic-submission"));
        yield* Effect.flip(eraser.erase(["synthetic-submission"]));
        yield* Effect.flip(
          redeliverer.redeliver({ submissionIds: ["synthetic-submission"] })
        );
      });

      yield* calls.pipe(
        Effect.provideContext(services),
        Effect.provideService(Tracer.Tracer, tracer)
      );

      expect(spans).toEqual([]);
    }).pipe(Effect.scoped)
);
