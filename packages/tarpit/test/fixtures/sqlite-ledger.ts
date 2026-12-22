import { DatabaseSync } from "node:sqlite";

import { Effect, FileSystem, Schema } from "effect";

import type { LedgerSql } from "../../src/ledger-sql.ts";
import { LedgerUnavailable } from "../../src/ledger-unavailable.ts";

const migration = new URL("../../migrations/0001_tarpit.sql", import.meta.url)
  .pathname;

const decodeRows = Schema.decodeUnknownSync(
  Schema.Array(Schema.Record(Schema.String, Schema.Json))
);

export const openSqliteLedger = Effect.fnUntraced(function* openSqliteLedger() {
  const fs = yield* FileSystem.FileSystem;

  const database = yield* Effect.acquireRelease(
    Effect.sync(() => new DatabaseSync(":memory:")),
    (opened) =>
      Effect.sync(() => {
        opened.close();
      })
  );

  const schema = yield* fs.readFileString(migration);

  yield* Effect.sync(() => {
    database.exec(schema);
  });

  const sql: LedgerSql = {
    batch: Effect.fn("TarpitLedger.batch")(
      function* batch(operation, statements) {
        return yield* Effect.try({
          catch: (cause) => new LedgerUnavailable({ cause, operation }),
          try: () => {
            database.exec("begin");

            try {
              const rows = statements.map(({ parameters, sql: text }) =>
                decodeRows(database.prepare(text).all(...parameters))
              );

              database.exec("commit");

              return rows;
            } finally {
              if (database.isTransaction) {
                database.exec("rollback");
              }
            }
          },
        });
      }
    ),
  };

  const query = (text: string) =>
    Effect.sync(() => decodeRows(database.prepare(text).all()));

  const exec = (text: string) =>
    Effect.sync(() => {
      database.exec(text);
    });

  return { exec, query, sql };
});
