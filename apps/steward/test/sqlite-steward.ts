import { DatabaseSync } from "node:sqlite";

import { NodeServices } from "@effect/platform-node";
import { StandardsStore } from "@rat-stack/standards/standards-store";
import { StandardsUnavailable } from "@rat-stack/standards/standards-unavailable.rejection";
import { VendorWatchStore } from "@rat-stack/vendor-watch/vendor-watch-store";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import {
  StewardSqlRows,
  stewardSqlLayer,
  stewardWriteFailure,
  wipeStewardIndexStatements,
} from "../src/steward-sql.ts";
import type { StewardSql } from "../src/steward-sql.ts";

const stewardMigrationDirectory = new URL("../migrations/", import.meta.url)
  .pathname;

export const sqliteStewardFixture = Effect.gen(function* buildSqliteSteward() {
  const fs = yield* FileSystem.FileSystem;

  const database = yield* Effect.acquireRelease(
    Effect.sync(() => new DatabaseSync(":memory:")),
    (db) =>
      Effect.sync(() => {
        db.close();
      })
  );

  const migrations = (yield* fs.readDirectory(stewardMigrationDirectory))
    .filter((file) => file.endsWith(".sql"))
    .toSorted();

  for (const name of migrations) {
    const sql = yield* fs.readFileString(
      `${stewardMigrationDirectory}/${name}`
    );

    yield* Effect.sync(() => {
      database.exec(sql);
    });
  }

  const driver: StewardSql = {
    query: Effect.fn("SqliteSteward.query")(
      function* query(operation, statement) {
        const rows = yield* Effect.try({
          try: () => {
            const prepared = database.prepare(statement.sql);
            prepared.setReadBigInts(true);

            return prepared
              .all(...statement.parameters)
              .map((row) =>
                Object.fromEntries(
                  Object.entries(row).map(([key, value]) => [
                    key,
                    Schema.is(Schema.BigInt)(value) ? Number(value) : value,
                  ])
                )
              );
          },
          catch: (cause) => new StandardsUnavailable({ operation, cause }),
        });

        return yield* Schema.decodeUnknownEffect(StewardSqlRows)(rows).pipe(
          Effect.mapError(
            (cause) => new StandardsUnavailable({ operation, cause })
          )
        );
      }
    ),
    batch: (statements) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          database.exec("BEGIN");
        }),
        () =>
          Effect.gen(function* runBatch() {
            for (const statement of statements) {
              yield* Effect.sync(() => {
                database.prepare(statement.sql).run(...statement.parameters);
              });
            }
          }),
        (_, exit) =>
          Effect.sync(() => {
            database.exec(Exit.isSuccess(exit) ? "COMMIT" : "ROLLBACK");
          })
      ).pipe(
        Effect.catchCause((cause) => Effect.fail(stewardWriteFailure(cause)))
      ),
  };

  const context = yield* Layer.build(stewardSqlLayer(Effect.succeed(driver)));
  const standardsStore = Context.get(context, StandardsStore);
  const vendorWatchStore = Context.get(context, VendorWatchStore);

  const wipe = driver.batch(wipeStewardIndexStatements);

  return { database, driver, standardsStore, vendorWatchStore, wipe };
}).pipe(Effect.provide(NodeServices.layer));
