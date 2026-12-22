import { DatabaseSync } from "node:sqlite";

import { NodeServices } from "@effect/platform-node";
import { InboxUnavailable } from "@rat-stack/decision-domain/inbox-unavailable.rejection";
import { Effect, Exit, FileSystem, Schema } from "effect";

import type { HubSql } from "../src/hub-ledger.ts";
import { inboxWriteFailure, SqlRows } from "../src/inbox-sql.ts";
import type { InboxSql } from "../src/inbox-sql.ts";

const migrationDirectory = new URL("../migrations/", import.meta.url).pathname;

const decodeRows = Schema.decodeUnknownEffect(SqlRows);

const openDatabase = Effect.acquireRelease(
  Effect.sync(() => new DatabaseSync(":memory:")),
  (database) =>
    Effect.sync(() => {
      database.close();
    })
);

const transact = <A, E>(database: DatabaseSync, effect: Effect.Effect<A, E>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      database.exec("BEGIN");
    }),
    () => effect,
    (_, exit) =>
      Effect.sync(() => {
        database.exec(Exit.isSuccess(exit) ? "COMMIT" : "ROLLBACK");
      })
  );

export const openIndexSql = Effect.gen(function* openIndexSql() {
  const files = yield* FileSystem.FileSystem;
  const database = yield* openDatabase;

  for (const name of (yield* files.readDirectory(
    migrationDirectory
  )).toSorted()) {
    const sql = yield* files.readFileString(`${migrationDirectory}/${name}`);

    yield* Effect.sync(() => {
      database.exec(sql);
    });
  }

  const driver: InboxSql = {
    query: Effect.fnUntraced(
      function* query(_operation, { parameters, sql }) {
        return yield* decodeRows(
          yield* Effect.sync(() => database.prepare(sql).all(...parameters))
        );
      },
      (rows, operation) =>
        rows.pipe(
          Effect.mapError((cause) => new InboxUnavailable({ operation, cause }))
        )
    ),
    batch: (statements) =>
      transact(
        database,
        Effect.forEach(
          statements,
          ({ parameters, sql }) =>
            Effect.sync(() => {
              database.prepare(sql).run(...parameters);
            }),
          { discard: true }
        )
      ).pipe(
        Effect.catchCause((cause) => Effect.fail(inboxWriteFailure(cause)))
      ),
  };

  return { database, driver };
}).pipe(Effect.provide(NodeServices.layer), Effect.orDie);

export const openHubSql = Effect.gen(function* openHubSql() {
  const database = yield* openDatabase;

  const sql: HubSql = {
    exec: (query, ...parameters) =>
      Effect.sync(() => database.prepare(query).all(...parameters)),
    transaction: (effect) => transact(database, effect),
  };

  return sql;
});
