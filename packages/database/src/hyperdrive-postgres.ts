import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle";
import type { StaticConnectionSource } from "@alchemy.run/sql/ConnectionSource";
import * as Output from "alchemy/Output";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

import {
  databaseMigrationDirectory,
  databaseSchemaFile,
} from "./migrations.js";
import { postgresRunLogLayer } from "./postgres-run-log.js";
import { DatabaseVendor } from "./vendor.js";

export type PostgresOrigin = Omit<
  Cloudflare.Hyperdrive.PublicOrigin,
  "scheme"
> & { readonly scheme: "postgres" | "postgresql" };

export type PostgresDevOrigin = Omit<
  Cloudflare.Hyperdrive.DevOrigin,
  "scheme"
> & { readonly scheme: "postgres" | "postgresql" };

export interface HyperdrivePostgresOptions {
  readonly id: string;
  readonly origin: PostgresOrigin;
  readonly dev?: PostgresDevOrigin;
  readonly migrate?: StaticConnectionSource;
}

const connectionString = (origin: PostgresOrigin | PostgresDevOrigin) => {
  const url = new URL(`${origin.scheme}://${origin.host}`);
  url.port = origin.port === undefined ? "" : String(origin.port);
  url.pathname = `/${origin.database}`;
  url.username = origin.user;
  url.password = Redacted.value(origin.password);
  url.searchParams.set("sslmode", "require");

  return Redacted.make(url.toString());
};

const makeHyperdriveVendor = Effect.fn("makeHyperdriveVendor")(
  function* makeHyperdriveVendor({
    id,
    origin,
    dev,
    migrationUrl,
  }: {
    readonly id: string;
    readonly origin: PostgresOrigin | Output.Output<PostgresOrigin>;
    readonly dev?: PostgresDevOrigin;
    readonly migrationUrl: StaticConnectionSource;
  }) {
    const migrations = yield* Drizzle.Schema(`${id}-postgres-schema`, {
      dialect: "postgres",
      out: databaseMigrationDirectory("postgres"),
      schema: databaseSchemaFile("postgres"),
    });

    const connectionOptions =
      dev === undefined
        ? { caching: { disabled: true }, origin }
        : { caching: { disabled: true }, dev, origin };

    const connection = yield* Cloudflare.Hyperdrive.Connection(
      `${id}-hyperdrive`,
      connectionOptions
    );

    if (globalThis.__ALCHEMY_RUNTIME__ !== true) {
      const { registerPostgresMigrations } = yield* Effect.promise(
        () => import("./postgres-migrations.js")
      );

      yield* registerPostgresMigrations({
        databaseId: connection.hyperdriveId,
        directory: databaseMigrationDirectory("postgres"),
        id,
        schemaHash: migrations.snapshotHash,
        source: migrationUrl,
      });
    }

    return { _tag: "HyperdrivePostgres" as const, connection, migrationUrl };
  }
);

export const databaseVendor = ({ id }: { readonly id: string }) => {
  const origin = Output.fromEffect(
    Config.all({
      scheme: Config.succeed("postgres" as const),
      host: Config.NonEmptyString("DATABASE_POSTGRES_HOST"),
      port: Config.Port("DATABASE_POSTGRES_PORT").pipe(
        Config.withDefault(5432)
      ),
      database: Config.NonEmptyString("DATABASE_POSTGRES_DATABASE"),
      user: Config.NonEmptyString("DATABASE_POSTGRES_USER"),
      password: Config.Redacted("DATABASE_POSTGRES_PASSWORD"),
    }).pipe(Effect.orDie)
  );

  return Layer.effect(
    DatabaseVendor,
    makeHyperdriveVendor({
      id,
      origin,
      migrationUrl: origin.pipe(Output.map(connectionString)),
    })
  );
};

export const HyperdrivePostgres = (options: HyperdrivePostgresOptions) =>
  Layer.unwrap(
    Effect.gen(function* buildHyperdrivePostgresLayer() {
      const vendor = yield* makeHyperdriveVendor({
        ...options,
        migrationUrl:
          options.migrate ?? connectionString(options.dev ?? options.origin),
      });

      return Layer.mergeAll(
        postgresRunLogLayer(vendor),
        Layer.succeed(DatabaseVendor, vendor)
      );
    })
  ).pipe(Layer.provide(Cloudflare.Hyperdrive.ConnectBinding));
