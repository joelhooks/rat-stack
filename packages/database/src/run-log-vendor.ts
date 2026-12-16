import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle";
import * as RuntimeContext from "alchemy/RuntimeContext";
import { desc, eq } from "drizzle-orm";
import type { Data } from "effect";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { DatabaseError } from "./model.js";
import { runLogLayer } from "./run-log.js";
import { RunLogs as D1RunLogs } from "./schema/d1.js";
import type { DatabaseVendorResource } from "./vendor.js";

export const RunLogLayer = (
  d1: Data.TaggedEnum.Value<DatabaseVendorResource, "D1">
) =>
  Layer.unwrap(
    Effect.gen(function* buildD1RunLog() {
      const client = yield* Cloudflare.D1.QueryDatabase(d1.database);

      const db = yield* Drizzle.D1(client);

      return runLogLayer(
        Effect.succeed({
          insert: (row) =>
            db
              .insert(D1RunLogs)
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
                Effect.provide(RuntimeContext.RuntimeContext.phantom)
              ),
          listRecent: (personId, limit) =>
            db
              .select()
              .from(D1RunLogs)
              .where(eq(D1RunLogs.personId, personId))
              .orderBy(desc(D1RunLogs.recordedAt), desc(D1RunLogs.id))
              .limit(limit)
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new DatabaseError({ cause, operation: "listRecent" })
                ),
                Effect.provide(RuntimeContext.RuntimeContext.phantom)
              ),
        })
      );
    })
  );
