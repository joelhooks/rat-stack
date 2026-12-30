import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect, it } from "@effect/vitest";
import { Stack, Stage } from "alchemy";
import { AlchemyContext } from "alchemy/AlchemyContext";
import { collection } from "alchemy/Provider";
import { inMemoryState } from "alchemy/State";
import { ConfigProvider, Effect, Layer, Redacted, Schema } from "effect";

import { BasinDeployConfig, basinStream, icebergSink } from "../src/index.js";

const SINK_TOKEN = "basin-declaration-test";

const Name = Schema.String.check(
  Schema.isPattern(/^[A-Za-z][A-Za-z0-9]{0,12}$/u)
);

it.effect.prop(
  "each Basin isolates its data and retains resources only in prod",
  {
    name: Name,
    stage: Schema.Literals([
      "prod",
      "test",
      "pr-123",
      "lane-basin",
      "live_joel",
    ]),
    table: Name,
  },
  ({ name, stage, table }) =>
    Stack(
      "BasinDeclaration",
      {
        providers: Layer.effect(Cloudflare.Providers, collection([])),
        state: inMemoryState(),
      },
      Effect.gen(function* declareBasin() {
        const { bucket, stream } = yield* basinStream(name);

        yield* icebergSink({
          bucketName: bucket.bucketName,
          maintenance: {
            compaction: { state: "enabled", targetSizeMb: "64" },
          },
          name,
          streamName: stream.name,
          table,
        });
      })
    ).pipe(
      Effect.tap((stack) =>
        Effect.sync(() => {
          expect(Object.keys(stack.resources).toSorted()).toEqual(
            ["Bucket", "Catalog", "Pipeline", "Sink", "Stream"].map(
              (suffix) => `${name}${suffix}`
            )
          );
          expect(stack.resources[`${name}Stream`]?.Props).toMatchObject({
            http: { enabled: false },
          });
          expect(stack.resources[`${name}Catalog`]?.Props).toMatchObject({
            compaction: { state: "enabled", targetSizeMb: "64" },
          });
          expect(stack.resources[`${name}Sink`]?.Props).toMatchObject({
            config: { namespace: "default", tableName: table },
            format: { compression: "zstd", type: "parquet" },
            type: "r2_data_catalog",
          });

          for (const resource of Object.values(stack.resources)) {
            expect(resource.RemovalPolicy).toBe(
              stage === "prod" ? "retain" : "destroy"
            );
          }
        })
      ),
      Effect.provideService(BasinDeployConfig, () =>
        ConfigProvider.fromUnknown({ EVENTS_SINK_TOKEN: SINK_TOKEN })
      ),
      Effect.provideService(Stage, stage),
      Effect.provideService(AlchemyContext, {
        adopt: false,
        dev: false,
        dotAlchemy: ".alchemy",
      }),
      Effect.scoped,
      Effect.asVoid
    )
);

const WithToken = Schema.Struct({ token: Schema.Redacted(Schema.String) });

const decodeCatalog = Schema.decodeUnknownEffect(WithToken);

const decodeSink = Schema.decodeUnknownEffect(
  Schema.Struct({ config: WithToken })
);

const Setting = Schema.Literals(["not named", "unset", "empty", "set"]);

it.effect.prop(
  "each catalog cleans up on its own token, or on the sink's when it has none",
  { first: Setting, second: Setting },
  (settings) =>
    Effect.gen(function* twoTables() {
      const tables = Object.entries(settings).map(([name, setting]) => ({
        name,
        setting,
      }));

      const tokens = Object.fromEntries(
        tables
          .filter(({ setting }) => setting === "set" || setting === "empty")
          .map(
            ({ name, setting }) =>
              [
                `${name}_TOKEN`,
                setting === "set" ? `fake-${name}-token` : "",
              ] as const
          )
      );

      const stack = yield* Stack(
        "CatalogTokens",
        {
          providers: Layer.effect(Cloudflare.Providers, collection([])),
          state: inMemoryState(),
        },
        Effect.gen(function* declareBoth() {
          for (const { name, setting } of tables) {
            const { bucket, stream } = yield* basinStream(name);

            yield* icebergSink({
              bucketName: bucket.bucketName,
              catalogTokenVariable:
                setting === "not named" ? undefined : `${name}_TOKEN`,
              name,
              streamName: stream.name,
              table: "rows",
            });
          }
        })
      ).pipe(
        Effect.provideService(BasinDeployConfig, () =>
          ConfigProvider.fromUnknown({
            EVENTS_SINK_TOKEN: SINK_TOKEN,
            ...tokens,
          })
        )
      );

      for (const { name, setting } of tables) {
        const catalog = yield* decodeCatalog(
          stack.resources[`${name}Catalog`]?.Props
        );

        const sink = yield* decodeSink(stack.resources[`${name}Sink`]?.Props);

        expect(Redacted.value(catalog.token)).toBe(
          setting === "set" ? `fake-${name}-token` : SINK_TOKEN
        );
        expect(Redacted.value(sink.config.token)).toBe(SINK_TOKEN);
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
