import { DatabaseSync } from "node:sqlite";

import { Platform } from "@alchemy.run/domain/Platform";
import type {
  AggregateKit,
  AggregateStore,
  ModelHost,
} from "@alchemy.run/domain/Platform";
import {
  Clock,
  Effect,
  Layer,
  Predicate,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { Mailwatch, Watches, mailwatchModel } from "./mailwatch-model.ts";

export class MailwatchStorageUnavailable extends Schema.TaggedError<
  MailwatchStorageUnavailable,
  { readonly brand: unique symbol }
>()("MailwatchStorageUnavailable", {
  operation: Schema.Literals(["open", "lock", "sql"]),
}) {
  override get message() {
    return `Mailwatch storage failed (${this.operation}). Check that the private database is writable and no other invocation holds its lock.`;
  }
}

const Stored = Schema.Struct({
  state: Schema.fromJsonString(Schema.Json),
  version: Schema.Natural,
});

const ReceiptRow = Schema.Struct({
  receipt: Schema.fromJsonString(
    Schema.Struct({
      stream: Schema.String,
      version: Schema.Natural,
      events: Schema.Array(Schema.Json),
      reply: Schema.Json,
    })
  ),
});

const Accepted = Schema.TaggedStruct("Accepted", {
  receipt: Schema.Struct({
    stream: Schema.String,
    version: Schema.Natural,
    events: Schema.Array(Schema.Unknown),
    reply: Schema.Unknown,
  }),
});

const readState = Schema.decodeUnknownSync(Stored);

const readReceipt = Schema.decodeUnknownSync(ReceiptRow);

const open = (file: string) =>
  Effect.acquireRelease(
    Effect.try({
      try: () => new DatabaseSync(file),
      catch: () => new MailwatchStorageUnavailable({ operation: "open" }),
    }),
    (database) =>
      Effect.sync(() => {
        database.close();
      })
  );

const sql = <A>(operation: () => A) =>
  Effect.try({
    try: operation,
    catch: () => new MailwatchStorageUnavailable({ operation: "sql" }),
  }).pipe(Effect.orDie);

const unsupported = Effect.die(
  new Error(
    "The Mailwatch SQLite host supports only its private unscheduled aggregate"
  )
);

const aggregateStore = Effect.fn("Mailwatch.storage.aggregate")(
  function* aggregate(
    database: DatabaseSync,
    kit: AggregateKit
  ): Effect.fn.Return<AggregateStore> {
    const stateQuery = yield* sql(() =>
      database.prepare(
        "SELECT state, version FROM mailwatch_state WHERE id = ?"
      )
    );

    const receiptQuery = yield* sql(() =>
      database.prepare(
        "SELECT receipt FROM mailwatch_receipts WHERE id = ? AND command = ?"
      )
    );

    const writeState = yield* sql(() =>
      database.prepare(
        "INSERT INTO mailwatch_state (id, state, version) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state, version = excluded.version"
      )
    );

    const writeReceipt = yield* sql(() =>
      database.prepare(
        "INSERT INTO mailwatch_receipts (id, command, receipt) VALUES (?, ?, ?)"
      )
    );

    const writeEvent = yield* sql(() =>
      database.prepare(
        "INSERT INTO mailwatch_events (id, sequence, event) VALUES (?, ?, ?)"
      )
    );

    const gate = yield* Semaphore.make(1);

    const state: AggregateStore["state"] = Effect.fn("Mailwatch.storage.read")(
      function* read(id) {
        const row = yield* sql(() => stateQuery.get(id));

        return row === undefined ? { state: null, version: 0 } : readState(row);
      }
    );

    const send: AggregateStore["send"] = Effect.fn("Mailwatch.storage.commit")(
      function* commit(id, command, meta) {
        const stored = yield* sql(() => receiptQuery.get(id, meta.commandId));

        if (stored !== undefined) {
          return Accepted.make({ receipt: readReceipt(stored).receipt });
        }

        const current = yield* state(id);
        const now = yield* Clock.currentTimeMillis;

        const result = yield* kit.handle({
          id,
          ...current,
          command,
          now,
          ...meta,
        });

        if (Predicate.isTagged(result, "Rejected")) {
          return result;
        }

        if (result.deliveries.length !== 0) {
          return yield* unsupported;
        }

        const receipt = {
          stream: `${kit.name}/${id}`,
          version: result.version,
          events: result.events.map(({ event }) => event),
          reply: result.reply ?? null,
        };

        yield* sql(() => {
          database.exec("BEGIN IMMEDIATE");

          try {
            writeState.run(id, JSON.stringify(result.state), result.version);
            writeReceipt.run(id, meta.commandId, JSON.stringify(receipt));

            for (const event of result.events) {
              writeEvent.run(id, event.envelope.seq, JSON.stringify(event));
            }

            database.exec("COMMIT");
          } catch (error) {
            database.exec("ROLLBACK");
            throw error;
          }
        });

        return Accepted.make({ receipt });
      },
      gate.withPermits(1)
    );

    return {
      state: (id) => gate.withPermits(1)(state(id)),
      send,
      schedule: () => unsupported,
      unschedule: () => unsupported,
      changes: () => Stream.fromEffect(unsupported),
      tail: () => Stream.fromEffect(unsupported),
    };
  }
);

const sqlitePlatform = (file: string) =>
  Layer.effect(
    Platform,
    Effect.gen(function* openSqlitePlatform() {
      const lock = yield* open(`${file}.writer-lock`);
      yield* Effect.try({
        try: () => {
          lock.exec("BEGIN IMMEDIATE");
        },
        catch: () => new MailwatchStorageUnavailable({ operation: "lock" }),
      });
      const database = yield* open(file);
      yield* sql(() => {
        database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS mailwatch_state (id TEXT PRIMARY KEY, state TEXT NOT NULL, version INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS mailwatch_receipts (id TEXT NOT NULL, command TEXT NOT NULL, receipt TEXT NOT NULL, PRIMARY KEY (id, command));
    CREATE TABLE IF NOT EXISTS mailwatch_events (id TEXT NOT NULL, sequence INTEGER NOT NULL, event TEXT NOT NULL, PRIMARY KEY (id, sequence));
  `);
      });

      const model = Effect.fn("Mailwatch.storage.host")(function* host({
        modelName,
      }: {
        readonly modelName: string;
      }): Effect.fn.Return<ModelHost> {
        if (modelName !== Mailwatch.modelName) {
          return yield* unsupported;
        }

        return {
          aggregate: (aggregate, kit) =>
            aggregate.aggregateName === Watches.aggregateName &&
            kit.targets.length === 0
              ? aggregateStore(database, kit)
              : unsupported,
          view: () => unsupported,
          policy: () => unsupported,
          projection: () => unsupported,
          stream: () => unsupported,
        };
      });

      return Platform.of({ model });
    })
  );

export const sqliteMailwatch = (file: string) =>
  mailwatchModel.pipe(
    Layer.provide(
      Layer.merge(sqlitePlatform(file), SecureRandom.layerWebCrypto)
    )
  );
