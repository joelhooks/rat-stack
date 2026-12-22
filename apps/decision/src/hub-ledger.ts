import { shownToPerson } from "@rat-stack/decision-domain/authority";
import { countInbox } from "@rat-stack/decision-domain/inbox";
import {
  bulletinFrame,
  cardFrame,
  InboxStreamFrame,
  needsResync,
  resyncFrame,
} from "@rat-stack/decision-domain/inbox-stream";
import {
  Bucket,
  BulletinRecord,
  CardRecord,
  CardState,
} from "@rat-stack/decision-domain/values";
import { Clock, Effect, Layer, Option, Schema } from "effect";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Base64Url from "effect/encoding/Base64Url";

import { InboxChange } from "./inbox-feed.ts";
import type { InboxChangeValue } from "./inbox-feed.ts";

type Frame = typeof InboxStreamFrame.Type;

type Card = typeof CardRecord.Type;

export interface HubSql {
  readonly exec: (
    query: string,
    ...parameters: readonly (number | string)[]
  ) => Effect.Effect<unknown>;
  readonly transaction: <A, E>(
    effect: Effect.Effect<A, E>
  ) => Effect.Effect<A, E>;
}

export interface HubLimits {
  readonly retainedFrames: number;
  readonly answeredForMs: number;
  readonly ticketForMs: number;
}

export const hubLimits: HubLimits = {
  retainedFrames: 500,
  answeredForMs: 604_800_000,
  ticketForMs: 15_000,
};

const tables = [
  `CREATE TABLE IF NOT EXISTS hub_streams (
    stream TEXT PRIMARY KEY NOT NULL, seq INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS hub_cards (
    id TEXT PRIMARY KEY NOT NULL, state TEXT NOT NULL, bucket TEXT NOT NULL,
    updated_at INTEGER NOT NULL, record_json TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS hub_bulletins (
    id TEXT PRIMARY KEY NOT NULL, record_json TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS hub_frames (
    cursor INTEGER PRIMARY KEY NOT NULL, frame_json TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS hub_tickets (
    hash TEXT PRIMARY KEY NOT NULL, expires_at INTEGER NOT NULL)`,
];

const decodeSeqs = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ seq: Schema.Natural }))
);

const decodeSpan = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({ oldest: Schema.Natural, newest: Schema.Natural }),
  ])
);

const decodeOpen = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ bucket: Bucket, state: CardState }))
);

const decodeCards = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ record_json: Schema.fromJsonString(CardRecord) })
  )
);

const decodeBulletins = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ record_json: Schema.fromJsonString(BulletinRecord) })
  )
);

const decodeFrames = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ frame_json: Schema.String }))
);

const decodeHashes = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ hash: Schema.String }))
);

const encodeFrame = Schema.encodeEffect(
  Schema.fromJsonString(InboxStreamFrame)
);

const encodeCard = Schema.encodeEffect(Schema.fromJsonString(CardRecord));

const encodeBulletin = Schema.encodeEffect(
  Schema.fromJsonString(BulletinRecord)
);

const encoder = new TextEncoder();

export const openHubLedger = Effect.fnUntraced(
  function* openHubLedger(sql: HubSql, limits: HubLimits = hubLimits) {
    const random = yield* SecureRandom.SecureRandom;
    const digest = yield* Digest.Digest;

    yield* Effect.forEach(tables, (table) => sql.exec(table), {
      discard: true,
    });

    const hashOf = (ticket: string) =>
      digest.digestHex(Digest.sha256, encoder.encode(ticket));

    const span = Effect.gen(function* span() {
      const [row] = yield* decodeSpan(
        yield* sql.exec(
          "SELECT coalesce(min(cursor), 0) AS oldest, coalesce(max(cursor), 0) AS newest FROM hub_frames"
        )
      );

      return row;
    });

    const isRepeat = Effect.fnUntraced(function* isRepeat({
      seq,
      stream,
    }: InboxChangeValue) {
      const [last] = yield* decodeSeqs(
        yield* sql.exec("SELECT seq FROM hub_streams WHERE stream = ?", stream)
      );

      if (last !== undefined && seq <= last.seq) {
        return true;
      }

      yield* sql.exec(
        "INSERT INTO hub_streams (stream, seq) VALUES (?, ?) ON CONFLICT (stream) DO UPDATE SET seq = excluded.seq",
        stream,
        seq
      );

      return false;
    });

    const keepCard = Effect.fnUntraced(function* keepCard(record: Card) {
      const now = yield* Clock.currentTimeMillis;

      yield* sql.exec(
        "DELETE FROM hub_cards WHERE state = 'answered' AND updated_at < ?",
        now - limits.answeredForMs
      );

      yield* record.state === "closed"
        ? sql.exec("DELETE FROM hub_cards WHERE id = ?", record.id)
        : sql.exec(
            `INSERT INTO hub_cards (id, state, bucket, updated_at, record_json)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (id) DO UPDATE SET
               state = excluded.state, bucket = excluded.bucket,
               updated_at = excluded.updated_at, record_json = excluded.record_json`,
            record.id,
            record.state,
            record.bucket,
            record.updatedAt,
            yield* encodeCard(record)
          );
    });

    const keepBulletin = Effect.fnUntraced(function* keepBulletin(
      bulletin: typeof BulletinRecord.Type
    ) {
      yield* bulletin.acknowledgedAt === undefined
        ? sql.exec(
            `INSERT INTO hub_bulletins (id, record_json) VALUES (?, ?)
             ON CONFLICT (id) DO UPDATE SET record_json = excluded.record_json`,
            bulletin.id,
            yield* encodeBulletin(bulletin)
          )
        : sql.exec("DELETE FROM hub_bulletins WHERE id = ?", bulletin.id);
    });

    const counts = Effect.gen(function* counts() {
      return countInbox(
        yield* decodeOpen(
          yield* sql.exec(
            "SELECT bucket, state FROM hub_cards WHERE state = 'open'"
          )
        )
      );
    });

    const frameOf = Effect.fnUntraced(function* frameOf(
      change: InboxChangeValue,
      cursor: number
    ) {
      return yield* InboxChange.match(change, {
        Card: Effect.fnUntraced(function* frameCard({ event, record }) {
          if (!shownToPerson(record)) {
            return Option.none<Frame>();
          }

          yield* keepCard(record);

          return cardFrame(cursor, event, record, yield* counts);
        }),
        Bulletin: Effect.fnUntraced(function* frameBulletin({
          bulletin,
          event,
        }) {
          yield* keepBulletin(bulletin);

          return Option.some(
            bulletinFrame(cursor, event, bulletin, yield* counts)
          );
        }),
      });
    });

    const append = Effect.fnUntraced(function* append(
      change: InboxChangeValue
    ) {
      if (yield* isRepeat(change)) {
        return Option.none<string>();
      }

      const { newest } = yield* span;
      const cursor = newest + 1;
      const frame = yield* frameOf(change, cursor);

      if (Option.isNone(frame)) {
        return Option.none<string>();
      }

      const json = yield* encodeFrame(frame.value);

      yield* sql.exec(
        "INSERT INTO hub_frames (cursor, frame_json) VALUES (?, ?)",
        cursor,
        json
      );

      yield* sql.exec(
        "DELETE FROM hub_frames WHERE cursor <= ?",
        cursor - limits.retainedFrames
      );

      return Option.some(json);
    });

    const snapshot = Effect.fnUntraced(function* snapshot(cursor: number) {
      const cards = yield* decodeCards(
        yield* sql.exec("SELECT record_json FROM hub_cards ORDER BY id")
      );

      const bulletins = yield* decodeBulletins(
        yield* sql.exec("SELECT record_json FROM hub_bulletins ORDER BY id")
      );

      return yield* encodeFrame(
        resyncFrame(
          cursor,
          cards.map(({ record_json }) => record_json),
          bulletins.map(({ record_json }) => record_json)
        )
      );
    });

    return {
      publish: Effect.fn("HubLedger.publish")(
        (changes: readonly InboxChangeValue[]) =>
          sql
            .transaction(
              Effect.forEach(changes, append, { concurrency: 1 }).pipe(
                Effect.map((frames) =>
                  frames.flatMap((frame) => Option.toArray(frame))
                )
              )
            )
            .pipe(Effect.orDie)
      ),
      catchUp: Effect.fn("HubLedger.catchUp")(function* catchUp(
        since: number | undefined
      ) {
        const { newest, oldest } = yield* span;

        if (since === undefined || needsResync(since, oldest, newest)) {
          return [yield* snapshot(newest)];
        }

        const frames = yield* decodeFrames(
          yield* sql.exec(
            "SELECT frame_json FROM hub_frames WHERE cursor > ? ORDER BY cursor",
            since
          )
        );

        return frames.map(({ frame_json }) => frame_json);
      }, Effect.orDie),
      cursor: span.pipe(
        Effect.map(({ newest }) => newest),
        Effect.orDie
      ),
      mintTicket: Effect.fn("HubLedger.mintTicket")(function* mintTicket() {
        const now = yield* Clock.currentTimeMillis;

        const ticket = Base64Url.encode(yield* random.randomBytes(32));

        const expiresAt = now + limits.ticketForMs;

        yield* sql.exec("DELETE FROM hub_tickets WHERE expires_at <= ?", now);

        yield* sql.exec(
          "INSERT INTO hub_tickets (hash, expires_at) VALUES (?, ?)",
          yield* hashOf(ticket),
          expiresAt
        );

        return { ticket, expiresAt };
      }),
      redeemTicket: Effect.fn("HubLedger.redeemTicket")(function* redeemTicket(
        ticket: string
      ) {
        const now = yield* Clock.currentTimeMillis;

        const redeemed = yield* decodeHashes(
          yield* sql.exec(
            "DELETE FROM hub_tickets WHERE hash = ? AND expires_at > ? RETURNING hash",
            yield* hashOf(ticket),
            now
          )
        );

        return redeemed.length === 1;
      }, Effect.orDie),
    };
  },
  Effect.provide(
    Layer.mergeAll(SecureRandom.layerWebCrypto, Digest.layerWebCrypto)
  )
);
