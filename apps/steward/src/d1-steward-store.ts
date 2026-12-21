// @effect-diagnostics-next-line nodeBuiltinImport:off -- This synchronous deploy prop must not require an additional Worker runtime service.
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { StandardsUnavailable } from "@rat-stack/standards/standards-unavailable.rejection";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import {
  StewardSqlRows,
  stewardSqlLayer,
  stewardWriteFailure,
} from "./steward-sql.ts";
import type { StewardSql } from "./steward-sql.ts";

export const stewardMigrationDirectory = (): string =>
  path.relative(
    process.cwd(),
    fileURLToPath(new URL("../migrations/", import.meta.url))
  );

export const D1StewardStore = stewardSqlLayer(
  Effect.gen(function* makeD1StewardStore() {
    const database = yield* Cloudflare.D1.Database(
      "StewardIndexDatabase",
      Effect.sync(() => ({
        migrations: stewardMigrationDirectory(),
      }))
    );

    const client = yield* Cloudflare.D1.QueryDatabase(database);

    const driver: StewardSql = {
      query: Effect.fn("D1StewardStore.query")(
        function* query(operation, statement) {
          const result = yield* client
            .prepare(statement.sql)
            .bind(...statement.parameters)
            .all()
            .pipe(
              Effect.provide(RuntimeContext.phantom),
              Effect.catchCause((cause) =>
                Effect.fail(new StandardsUnavailable({ operation, cause }))
              )
            );

          return yield* Schema.decodeUnknownEffect(StewardSqlRows)(
            result.results
          ).pipe(
            Effect.mapError(
              (cause) => new StandardsUnavailable({ operation, cause })
            )
          );
        }
      ),
      batch: Effect.fn("D1StewardStore.batch")(function* batch(statements) {
        yield* client
          .batch(
            statements.map((statement) =>
              client.prepare(statement.sql).bind(...statement.parameters)
            )
          )
          .pipe(
            Effect.provide(RuntimeContext.phantom),
            Effect.catchCause((cause) =>
              Effect.fail(stewardWriteFailure(cause))
            )
          );
      }),
    };

    return driver;
  })
).pipe(Layer.provide(Cloudflare.D1.QueryDatabaseBinding));
