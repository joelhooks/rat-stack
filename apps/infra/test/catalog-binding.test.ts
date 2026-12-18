import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { AuthProviders, Stage } from "alchemy";
import { AlchemyContextLive } from "alchemy/AlchemyContext";
import * as Output from "alchemy/Output";
import { unpackEnvValue } from "alchemy/RuntimeContext";
import { State } from "alchemy/State";
import { ConfigProvider, Effect, Layer, Redacted, Schema } from "effect";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HttpClient from "effect/http/HttpClient";

import site from "../../site/package.json" with { type: "json" };
import stack from "../alchemy.run.js";

const installed = Object.hasOwn(site.dependencies, "@rat-stack/catalog-server");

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
      Effect.die("catalog-declaration-must-not-call-provider")
    )
  )
);

const namespaces = [
  "Catalog.DomainDirectory",
  "Catalog.ItemAggregate",
  "Catalog.FeedbackAggregate",
  "Catalog.ItemHistoryView",
  "Catalog.ItemHistoryViewRun",
  "Catalog.CatalogIndexProjection",
  "Catalog.CatalogIndexProjectionRun",
  "Catalog.FeedbackIndexProjection",
  "Catalog.FeedbackIndexProjectionRun",
];

for (const { token, label, stage } of [
  { token: undefined, label: "absent", stage: "prod" },
  { token: "", label: "empty", stage: "prod" },
  { token: "synthetic-declaration-token", label: "configured", stage: "prod" },
  {
    token: "synthetic-declaration-token",
    label: "configured",
    stage: "lane-test",
  },
]) {
  it.effect(
    `keeps Catalog identities and private bindings in ${stage} with ${label} credentials`,
    () =>
      Effect.gen(function* verifyCatalogBindings() {
        const base = { EMAIL_FORWARD_TO: "forward@example.test" };

        const environment =
          token === undefined
            ? base
            : { ...base, CATALOG_OPERATOR_TOKEN: token };

        const config = ConfigProvider.fromUnknown(environment);

        const compiled = yield* stack.pipe(
          Effect.provide(services),
          Effect.provideService(Stage, stage),
          Effect.provideService(ConfigProvider.ConfigProvider, config)
        );

        const policy = stage === "prod" ? "retain" : "destroy";

        const resources = Object.values(compiled.resources).filter(({ FQN }) =>
          FQN.includes("Catalog")
        );

        expect(
          Object.fromEntries(
            resources.map(({ FQN, Type, RemovalPolicy }) => [
              FQN,
              [Type, RemovalPolicy],
            ])
          )
        ).toEqual(
          installed
            ? {
                CatalogWorker: ["Cloudflare.Worker", policy],
                CatalogIndexDatabase: ["Cloudflare.D1Database", policy],
                "Catalog.DomainBackfill": ["Cloudflare.Workflow", policy],
                "Catalog.DomainBackfillRun": [
                  "Cloudflare.Domain.Backfill",
                  policy,
                ],
              }
            : {}
        );

        const bindings = compiled.bindings.Mischief?.filter(
          ({ sid }) => sid === "CatalogWorker"
        );

        expect(bindings).toHaveLength(installed ? 1 : 0);
        expect(Object.hasOwn(compiled.output, "catalogUrl")).toBe(installed);

        if (!installed) {
          expect(compiled.bindings.CatalogWorker).toBeUndefined();

          return;
        }

        const workerBindings = compiled.bindings.CatalogWorker ?? [];
        expect(new Set(workerBindings.map(({ sid }) => sid))).toEqual(
          new Set([
            ...namespaces,
            ...(token !== undefined && token !== ""
              ? ["CATALOG_OPERATOR_TOKEN"]
              : []),
            "CatalogIndexDatabase",
            "Catalog.DomainBackfill",
          ])
        );

        for (const name of namespaces) {
          for (const binding of workerBindings.filter(
            ({ sid }) => sid === name
          )) {
            expect(binding.data).toMatchObject({
              bindings: [
                { name, className: name, type: "durable_object_namespace" },
              ],
            });
          }
        }

        const declared = yield* Schema.decodeUnknownEffect(SuggestionBinding)(
          bindings?.at(0)?.data
        );

        expect(declared.bindings).toHaveLength(1);
        const binding = declared.bindings.at(0);
        expect(binding).toMatchObject({ name: "CATALOG", type: "service" });

        const upstream = yield* Schema.decodeUnknownEffect(
          Schema.Record(Schema.String, Schema.Unknown)
        )(Output.resolveUpstream(binding?.service));

        expect(Object.keys(upstream)).toEqual(["CatalogWorker"]);

        const props = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            env: Schema.Record(Schema.String, Schema.Unknown),
          })
        )(compiled.resources.CatalogWorker?.Props);

        if (token === undefined || token === "") {
          expect(declared.env).toEqual({});
          expect(props.env).not.toHaveProperty("CATALOG_OPERATOR_TOKEN");
        } else {
          const secret = declared.env.CATALOG_OPERATOR_TOKEN;
          expect(Redacted.isRedacted(secret)).toBe(true);
          expect(String(secret)).not.toContain(token);

          if (Redacted.isRedacted(secret)) {
            expect(Redacted.value(secret)).toBe(token);
          }

          const bound = yield* Output.evaluate(
            props.env.CATALOG_OPERATOR_TOKEN,
            {}
          ).pipe(
            Effect.provideService(
              State,
              Effect.die("secret-evaluation-must-not-read-state")
            ),
            Effect.provideService(ConfigProvider.ConfigProvider, config)
          );

          expect(Redacted.isRedacted(bound)).toBe(true);

          if (Redacted.isRedacted(bound)) {
            const packed = yield* Schema.decodeUnknownEffect(Schema.String)(
              Redacted.value(bound)
            );

            const runtimeToken = yield* Schema.decodeUnknownEffect(
              Schema.Redacted(Schema.String)
            )(unpackEnvValue<unknown>(packed));

            expect(Redacted.value(runtimeToken)).toBe(token);
          }
        }
      })
  );
}
