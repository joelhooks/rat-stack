import * as Cloudflare from "@alchemy.run/cloudflare";
import {
  Address,
  MessageSummary,
  ParsedMessage,
  openMailbox,
  summary,
} from "@rat-stack/burner-mail";
import { Effect, Schema } from "effect";

import CallerIndex from "./caller-index.ts";
import { sqlite } from "./storage.ts";

const addressRow = Schema.Struct({
  ...Address.fields,
  owner: Schema.String,
  label: Schema.NullOr(Schema.String),
});

const decodeAddress = Schema.decodeUnknownEffect(addressRow);

const decodeMessage = Schema.decodeUnknownEffect(
  Schema.Struct({ payload: Schema.fromJsonString(ParsedMessage) })
);

const decodeSummaries = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ metadata: Schema.fromJsonString(MessageSummary) })
  )
);

const decodeInbound = Schema.decodeEffect(ParsedMessage);

export default class BurnerMailbox extends Cloudflare.DurableObject<BurnerMailbox>()(
  "BurnerMailbox",
  Effect.gen(function* declareMailbox() {
    const state = yield* Cloudflare.DurableObjectState;
    const indexes = yield* CallerIndex;

    // @effect-diagnostics-next-line returnEffectInGen:off -- Alchemy starts this Effect once per Durable Object instance.
    return Effect.gen(function* startMailbox() {
      const db = yield* sqlite(state);

      const address = Effect.gen(function* address() {
        if (!(yield* db.exists("mailbox"))) {
          return null;
        }

        const [row] = yield* db.rows(
          "SELECT address_id AS addressId,address,owner_caller_id AS owner,label,created_at AS createdAt,expires_at AS expiresAt,(expires_at-created_at)/1000 AS ttlSeconds FROM mailbox"
        );

        const { label, ...box } = yield* decodeAddress(row).pipe(Effect.orDie);

        return label === null ? box : { ...box, label };
      });

      return yield* openMailbox({
        address,
        insert: Effect.fnUntraced(function* insert(box) {
          yield* db.transaction(
            Effect.gen(function* initialize() {
              yield* db.rows(
                "CREATE TABLE mailbox(address_id TEXT PRIMARY KEY,address TEXT NOT NULL,owner_caller_id TEXT NOT NULL,label TEXT,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL)"
              );
              yield* db.rows(
                "CREATE TABLE messages(message_id TEXT PRIMARY KEY,metadata TEXT NOT NULL,payload TEXT NOT NULL)"
              );
              yield* db.rows(
                "INSERT INTO mailbox VALUES(?,?,?,?,?,?)",
                box.addressId,
                box.address,
                box.owner,
                box.label ?? null,
                box.createdAt,
                box.expiresAt
              );
              yield* db.schedule(box.expiresAt);
            })
          );
        }),
        summaries: db.rows("SELECT metadata FROM messages ORDER BY rowid").pipe(
          Effect.flatMap(decodeSummaries),
          Effect.map((rows) => rows.map((row) => row.metadata)),
          Effect.orDie
        ),
        append: Effect.fnUntraced(function* append(message) {
          const checked = yield* decodeInbound(message).pipe(Effect.orDie);
          yield* db.rows(
            "INSERT INTO messages VALUES(?,?,?)",
            checked.messageId,
            JSON.stringify(summary(checked)),
            JSON.stringify(checked)
          );
        }),
        read: Effect.fnUntraced(function* read(id) {
          const [row] = yield* db.rows(
            "SELECT payload FROM messages WHERE message_id=?",
            id
          );

          return row === undefined
            ? undefined
            : (yield* decodeMessage(row).pipe(Effect.orDie)).payload;
        }),
        schedule: db.schedule,
        purge: Effect.fnUntraced(function* purge(box) {
          yield* db.clear;
          yield* indexes.getByName(box.owner).remove(box.addressId);
        }),
      });
    });
  })
) {}
