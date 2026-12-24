import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { AuthProviders, Stage } from "alchemy";
import { AlchemyContextLive } from "alchemy/AlchemyContext";
import { ConfigProvider, Effect, Layer, Redacted, Schema } from "effect";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HttpClient from "effect/http/HttpClient";
import { afterAll, vi } from "vitest";

import site from "../../site/package.json" with { type: "json" };
import stack from "../alchemy.run.js";

const installed = Object.hasOwn(site.dependencies, "@rat-stack/events");

afterAll(() => vi.unstubAllEnvs());

const services = Layer.mergeAll(
  AlchemyContextLive.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        NodeServices.layer,
        SecureRandom.layerWebCrypto,
        Digest.layerWebCrypto
      )
    )
  ),
  Layer.succeed(AuthProviders, {}),
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(() =>
      Effect.die("stack-declaration-must-not-call-provider")
    )
  )
);

const WithToken = Schema.Struct({ token: Schema.Redacted(Schema.String) });

const decodeCatalog = Schema.decodeUnknownEffect(WithToken);

const decodeSink = Schema.decodeUnknownEffect(
  Schema.Struct({ config: WithToken })
);

it.effect.skipIf(!installed)(
  "the events catalog cleans up on EVENTS_CATALOG_TOKEN and the sink keeps its own",
  () =>
    Effect.gen(function* declareEvents() {
      for (const own of [undefined, "fake-events-bucket-token"]) {
        vi.stubEnv("EVENTS_CATALOG_TOKEN", own);

        const compiled = yield* stack.pipe(
          Effect.provide(services),
          Effect.provideService(Stage, "prod"),
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromUnknown({
              EMAIL_FORWARD_TO: "forward@example.test",
              EVENTS_ENABLED: true,
            })
          )
        );

        const resources = Object.values(compiled.resources);

        const catalogs = yield* Effect.forEach(
          resources.filter(({ Type }) => Type === "Cloudflare.R2.DataCatalog"),
          ({ Props }) => decodeCatalog(Props)
        );

        const sinks = yield* Effect.forEach(
          resources.filter(({ Type }) => Type === "Cloudflare.Pipelines.Sink"),
          ({ Props }) => decodeSink(Props)
        );

        expect(catalogs.map(({ token }) => Redacted.value(token))).toEqual([
          own ?? "test-token",
        ]);
        expect(sinks.map(({ config }) => Redacted.value(config.token))).toEqual(
          ["test-token"]
        );
      }
    })
);
