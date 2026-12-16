import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DrizzlePostgres from "@alchemy.run/drizzle/Postgres";
import * as RuntimeContext from "alchemy/RuntimeContext";
import { desc, eq } from "drizzle-orm";
import type { Data } from "effect";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";

import { connectionLease } from "./connection-lease.js";
import { DatabaseError } from "./model.js";
import { runLogLayer } from "./run-log.js";
import { RunLogs as PostgresRunLogs } from "./schema/postgres.js";
import type { DatabaseVendorResource } from "./vendor.js";

export const RELEASE_IDLE_POSTGRES_LEASE_AFTER = "250 millis";

export const postgresRunLogLayer = (
  postgres: Data.TaggedEnum.Value<DatabaseVendorResource, "HyperdrivePostgres">
) =>
  Layer.unwrap(
    Effect.gen(function* buildHyperdrivePostgresRunLog() {
      const client = yield* Cloudflare.Hyperdrive.Connect(postgres.connection);

      const db = yield* DrizzlePostgres.Postgres(client.connectionString);

      const lease = yield* connectionLease({
        acquire: Effect.scope,
        idleTimeToLive: RELEASE_IDLE_POSTGRES_LEASE_AFTER,
      });

      return runLogLayer(
        Effect.succeed({
          insert: (row) =>
            lease.use((poolScope) =>
              db
                .insert(PostgresRunLogs)
                .values({
                  capability: row.capability,
                  failureTag: row.failureTag,
                  id: row.id,
                  outcome: row.outcome,
                  personId: row.personId,
                  recordedAt: row.recordedAt,
                })
                .returning()
                .pipe(
                  Effect.map(([inserted]) => inserted),
                  Effect.mapError(
                    (cause) => new DatabaseError({ cause, operation: "record" })
                  ),
                  Effect.provide(RuntimeContext.RuntimeContext.phantom),
                  Scope.provide(poolScope)
                )
            ),
          listRecent: (personId, limit) =>
            lease.use((poolScope) =>
              db
                .select()
                .from(PostgresRunLogs)
                .where(eq(PostgresRunLogs.personId, personId))
                .orderBy(
                  desc(PostgresRunLogs.recordedAt),
                  desc(PostgresRunLogs.id)
                )
                .limit(limit)
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new DatabaseError({
                        cause,
                        operation: "listRecent",
                      })
                  ),
                  Effect.provide(RuntimeContext.RuntimeContext.phantom),
                  Scope.provide(poolScope)
                )
            ),
        })
      );
    })
  );
