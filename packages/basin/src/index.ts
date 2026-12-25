import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Output from "alchemy/Output";
import "alchemy/Phase";
import { retain } from "alchemy/RemovalPolicy";
import { Stage } from "alchemy/Stage";
import { Config, ConfigProvider, Effect, Option } from "effect";
import { identity } from "effect/Function";

const retainInProd =
  globalThis.__ALCHEMY_RUNTIME__ === true
    ? identity
    : retain(Stage.pipe(Effect.map((stage) => stage === "prod")));

export const basinStream = Effect.fn("basinStream")(function* basinStream(
  name: string
) {
  const bucket = yield* Cloudflare.R2.Bucket(`${name}Bucket`, {}).pipe(
    retainInProd
  );

  const stream = yield* Cloudflare.Pipelines.Stream(`${name}Stream`, {
    http: { enabled: false },
  }).pipe(retainInProd);

  return { bucket, stream } as const;
});

const sinkToken = Config.Redacted("EVENTS_SINK_TOKEN").pipe(
  Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv())
);

const optionalToken = (variable: string) =>
  Config.option(Config.Redacted(variable)).pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnv()
    )
  );

export type CatalogMaintenance = Pick<
  Cloudflare.R2.DataCatalogProps,
  "compaction" | "snapshotExpiration"
>;

export interface IcebergSinkOptions {
  readonly bucketName: Output.Output<string>;
  readonly catalogTokenVariable?: string | undefined;
  readonly maintenance?: CatalogMaintenance;
  readonly name: string;
  readonly streamName: Output.Output<string>;
  readonly table: string;
}

// @effect-diagnostics-next-line effectFnOpportunity:off -- a module-level Effect.fn call cannot tree-shake, and Mischief imports this module for basinStream
export const icebergSink = ({
  bucketName,
  catalogTokenVariable,
  maintenance = {},
  name,
  streamName,
  table,
}: IcebergSinkOptions) =>
  Effect.gen(function* declareIcebergSink() {
    const token = yield* sinkToken;

    const catalogToken =
      catalogTokenVariable === undefined
        ? Option.none()
        : yield* optionalToken(catalogTokenVariable);

    const catalog = yield* Cloudflare.R2.DataCatalog(`${name}Catalog`, {
      ...maintenance,
      bucket: bucketName,
      token: Option.getOrElse(catalogToken, () => token),
    }).pipe(retainInProd);

    const sink = yield* Cloudflare.Pipelines.Sink(`${name}Sink`, {
      config: {
        bucket: catalog.bucketName,
        namespace: "default",
        tableName: table,
        token,
      },
      format: { compression: "zstd", type: "parquet" },
      type: "r2_data_catalog",
    }).pipe(retainInProd);

    return yield* Cloudflare.Pipelines.Pipeline(`${name}Pipeline`, {
      sql: Output.interpolate`INSERT INTO ${sink.name} SELECT * FROM ${streamName}`,
    }).pipe(retainInProd);
  });
