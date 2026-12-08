import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { AuthProviders, Stage } from "alchemy";
import { AlchemyContextLive } from "alchemy/AlchemyContext";
import * as Output from "alchemy/Output";
import { ConfigProvider, Effect, Layer, Redacted, Schema } from "effect";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HttpClient from "effect/http/HttpClient";

import stack from "../alchemy.run.js";

const services = (config: Record<string, string>) =>
  Layer.mergeAll(
    AlchemyContextLive.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          NodeServices.layer,
          SecureRandom.layerWebCrypto,
          Digest.layerWebCrypto
        )
      )
    ),
    Layer.succeed(Stage, "prod"),
    Layer.succeed(AuthProviders, {}),
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(() =>
        Effect.die("binding-declaration-must-not-call-provider")
      )
    ),
    ConfigProvider.layer(
      ConfigProvider.fromUnknown({
        EMAIL_FORWARD_TO: "forward@example.test",
        ...config,
      })
    )
  );

const SuggestionBinding = Schema.Struct({
  bindings: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      service: Schema.Unknown,
      type: Schema.String,
    })
  ),
  env: Schema.Record(Schema.String, Schema.Unknown),
});

const declaredBinding = stack.pipe(
  Effect.flatMap((compiled) =>
    Schema.decodeUnknownEffect(SuggestionBinding)(
      compiled.bindings.Mischief?.find(
        (binding) => binding.sid === "CatalogWorker"
      )?.data
    )
  )
);

it.effect(
  "binds the Catalog Worker to Mischief as a private service with the operator token as a redacted secret",
  () =>
    Effect.gen(function* checkSuggestionBinding() {
      const declared = yield* declaredBinding;
      const binding = declared.bindings.at(0);

      expect(declared.bindings).toHaveLength(1);
      expect(binding).toMatchObject({ name: "CATALOG", type: "service" });
      expect(
        Object.keys(
          yield* Schema.decodeUnknownEffect(
            Schema.Record(Schema.String, Schema.Unknown)
          )(Output.resolveUpstream(binding?.service))
        )
      ).toEqual(["CatalogWorker"]);

      const token = declared.env.CATALOG_OPERATOR_TOKEN;

      expect(Redacted.isRedacted(token)).toBe(true);
      expect(String(token)).not.toContain("synthetic-operator-token");
    }).pipe(
      Effect.provide(
        services({ CATALOG_OPERATOR_TOKEN: "synthetic-operator-token" })
      )
    )
);

it.effect(
  "declares the service binding without a token when none is configured, so suggestions fail closed",
  () =>
    Effect.gen(function* checkUnconfiguredBinding() {
      const declared = yield* declaredBinding;

      expect(declared.bindings).toHaveLength(1);
      expect(declared.env).toEqual({});
    }).pipe(Effect.provide(services({})))
);
