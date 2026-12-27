import * as Cloudflare from "@alchemy.run/cloudflare";
import { maxAddresses } from "@rat-stack/burner-mail";
import { Clock, Effect, Schema, Semaphore } from "effect";

import { sqlite } from "./storage.ts";

const decodeEntries = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ addressId: Schema.String, expiresAt: Schema.Int })
  )
);

export default class CallerIndex extends Cloudflare.DurableObject<CallerIndex>()(
  "CallerIndex",
  Effect.gen(function* declareIndex() {
    const state = yield* Cloudflare.DurableObjectState;

    // @effect-diagnostics-next-line returnEffectInGen:off -- Alchemy starts this Effect once per Durable Object instance.
    return Effect.gen(function* startIndex() {
      const db = yield* sqlite(state);
      const mutex = yield* Semaphore.make(1);

      const entries = db
        .rows(
          "SELECT address_id AS addressId,expires_at AS expiresAt FROM addresses ORDER BY expires_at,address_id"
        )
        .pipe(Effect.flatMap(decodeEntries), Effect.orDie);

      const update = Effect.fnUntraced(
        function* update(
          remove: string | null,
          add: { id: string; expiresAt: number } | null
        ) {
          const now = yield* Clock.currentTimeMillis;

          if (!add && !(yield* db.exists("addresses"))) {
            return [];
          }

          const result = yield* db.transaction(
            Effect.gen(function* change() {
              if (add) {
                yield* db.rows(
                  "CREATE TABLE IF NOT EXISTS addresses(address_id TEXT PRIMARY KEY,expires_at INTEGER NOT NULL)"
                );
              }

              yield* db.rows(
                "DELETE FROM addresses WHERE expires_at<=? OR address_id=?",
                now,
                remove ?? null
              );
              const current = yield* entries;

              if (add && current.length < maxAddresses && add.expiresAt > now) {
                yield* db.rows(
                  "INSERT INTO addresses VALUES(?,?)",
                  add.id,
                  add.expiresAt
                );
                const updated = yield* entries;
                yield* db.schedule(updated[0]?.expiresAt ?? add.expiresAt);

                return updated;
              }

              if (current[0]) {
                yield* db.schedule(current[0].expiresAt);
              }

              return current;
            })
          );

          if (result.length === 0) {
            yield* db.clear;
          }

          return result.map((entry) => entry.addressId);
        },
        (effect) => mutex.withPermit(effect)
      );

      return {
        reserve: Effect.fnUntraced(function* reserve(
          id: string,
          expiresAt: number
        ) {
          return (yield* update(null, { id, expiresAt })).includes(id);
        }),
        list: () => update(null, null),
        remove: (id: string) => update(id, null).pipe(Effect.asVoid),
        alarm: () => update(null, null).pipe(Effect.asVoid),
      };
    });
  })
) {}
