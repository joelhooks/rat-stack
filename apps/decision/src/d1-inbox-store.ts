// @effect-diagnostics-next-line nodeBuiltinImport:off -- This synchronous deploy prop must not require an additional Worker runtime service.
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { InboxUnavailable } from "@rat-stack/decision-domain/inbox-unavailable.rejection";
import { retain } from "alchemy/RemovalPolicy";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Stage } from "alchemy/Stage";
import { Effect, Layer, Schema } from "effect";
import { identity } from "effect/Function";

import { inboxSqlLayer, inboxWriteFailure, SqlRows } from "./inbox-sql.ts";
import type { InboxSql } from "./inbox-sql.ts";

const retainInProd =
  globalThis.__ALCHEMY_RUNTIME__ === true
    ? identity
    : retain(Stage.pipe(Effect.map((stage) => stage === "prod")));

export const decisionMigrationDirectory = () =>
  path.relative(
    process.cwd(),
    fileURLToPath(new URL("../migrations/", import.meta.url))
  );

const DecisionIndexDatabase = Cloudflare.D1.Database(
  "DecisionIndexDatabase",
  Effect.sync(() => ({ migrations: decisionMigrationDirectory() }))
).pipe(retainInProd);

const decodeRows = Schema.decodeUnknownEffect(SqlRows);

export const D1InboxStore = inboxSqlLayer(
  Effect.gen(function* makeD1InboxStore() {
    const client = yield* Cloudflare.D1.QueryDatabase(
      yield* DecisionIndexDatabase
    );

    const driver: InboxSql = {
      query: Effect.fn("D1InboxStore.query")((operation, { parameters, sql }) =>
        client
          .prepare(sql)
          .bind(...parameters)
          .all()
          .pipe(
            Effect.provide(RuntimeContext.phantom),
            Effect.flatMap(({ results }) => decodeRows(results)),
            Effect.catchCause((cause) =>
              Effect.fail(new InboxUnavailable({ operation, cause }))
            )
          )
      ),
      batch: Effect.fn("D1InboxStore.batch")(function* batch(statements) {
        yield* client
          .batch(
            statements.map(({ parameters, sql }) =>
              client.prepare(sql).bind(...parameters)
            )
          )
          .pipe(
            Effect.provide(RuntimeContext.phantom),
            Effect.catchCause((cause) => Effect.fail(inboxWriteFailure(cause)))
          );
      }),
    };

    return driver;
  })
).pipe(Layer.provide(Cloudflare.D1.QueryDatabaseBinding));
