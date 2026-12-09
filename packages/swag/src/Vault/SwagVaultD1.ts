// @effect-diagnostics-next-line nodeBuiltinImport:off -- This synchronous deploy prop must not require an additional Worker runtime service.
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ContactVault } from "../Contact/ContactVault.ts";
import { SwagWallStore } from "../Wall/SwagWallStore.ts";
import { ContactVaultWriter } from "./ContactVaultWriter.ts";
import {
  contactVaultOf,
  contactVaultWriterOf,
  swagWallStoreOf,
} from "./VaultSql.ts";
import type { VaultSqlDriver } from "./VaultSql.ts";

export const swagVaultMigrationDirectory = (): string =>
  path.relative(
    process.cwd(),
    fileURLToPath(new URL("../../migrations/", import.meta.url))
  );

export const SwagVaultDatabase = Cloudflare.D1.Database(
  "SwagVaultDatabase",
  Effect.sync(() => ({ migrations: swagVaultMigrationDirectory() }))
);

const d1Driver = Effect.gen(function* makeSwagVaultDriver() {
  const client = yield* Cloudflare.D1.QueryDatabase(yield* SwagVaultDatabase);

  const driver: VaultSqlDriver = {
    all: (statement) =>
      client
        .prepare(statement.sql)
        .bind(...statement.parameters)
        .all()
        .pipe(
          Effect.map((result) => result.results),
          Effect.provide(RuntimeContext.phantom),
          Effect.orDie
        ),
    batch: (statements) =>
      client
        .batch(
          statements.map((statement) =>
            client.prepare(statement.sql).bind(...statement.parameters)
          )
        )
        .pipe(
          Effect.asVoid,
          Effect.provide(RuntimeContext.phantom),
          Effect.orDie
        ),
  };

  return driver;
});

export const SwagVaultReaderD1 = Layer.effect(
  ContactVault,
  d1Driver.pipe(Effect.map(contactVaultOf))
).pipe(Layer.provide(Cloudflare.D1.QueryDatabaseBinding));

export const SwagWallStoreD1 = Layer.effect(
  SwagWallStore,
  d1Driver.pipe(Effect.map(swagWallStoreOf))
).pipe(Layer.provide(Cloudflare.D1.QueryDatabaseBinding));

export const SwagVaultWriterD1 = Layer.effect(
  ContactVaultWriter,
  d1Driver.pipe(Effect.map(contactVaultWriterOf))
).pipe(Layer.provide(Cloudflare.D1.QueryDatabaseBinding));
