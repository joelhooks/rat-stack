import { DatabaseSync } from "node:sqlite";

import { Platform } from "@alchemy.run/domain/Platform";
import type {
  AggregateKit,
  AggregateStore,
  ModelHost,
} from "@alchemy.run/domain/Platform";
import {
  Clock,
  Context,
  Effect,
  Exit,
  Layer,
  Predicate,
  Schema,
  Semaphore,
  Stream,
} from "effect";

import { StoreBroken, StoreBusy } from "./store-failures.js";

const StateRow = Schema.Struct({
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

const EventRow = Schema.Struct({
  sequence: Schema.Natural,
  event: Schema.fromJsonString(Schema.Json),
});

const readState = Schema.decodeUnknownSync(StateRow);

const readReceipt = Schema.decodeUnknownSync(ReceiptRow);

const readEvents = Schema.decodeUnknownSync(Schema.Array(EventRow));

const BUSY_MS = 10_000;

const tables = `
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = FULL;
  CREATE TABLE IF NOT EXISTS states (stream TEXT PRIMARY KEY, state TEXT NOT NULL, version INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS receipts (stream TEXT NOT NULL, command TEXT NOT NULL, receipt TEXT NOT NULL, PRIMARY KEY (stream, command));
  CREATE TABLE IF NOT EXISTS events (stream TEXT NOT NULL, sequence INTEGER NOT NULL, event TEXT NOT NULL, PRIMARY KEY (stream, sequence));
`;

const LOCKED = 5;

const isLocked = (cause: unknown) =>
  Predicate.hasProperty(cause, "errcode") && cause.errcode === LOCKED;

const sql = <A>(operation: () => A) =>
  Effect.try({
    try: operation,
    catch: (cause) =>
      isLocked(cause)
        ? new StoreBusy({ waitedMs: BUSY_MS })
        : new StoreBroken({ cause }),
  });

const openFile = (file: string) =>
  Effect.acquireRelease(
    sql(() => {
      const database = new DatabaseSync(file, { timeout: BUSY_MS });

      database.exec(tables);

      return database;
    }),
    (database) =>
      Effect.sync(() => {
        database.close();
      })
  );

export interface Recorded {
  readonly sequence: number;
  readonly event: Schema.Json;
}

export class EventFile extends Context.Service<
  EventFile,
  {
    readonly file: string;
    readonly since: (
      stream: string,
      sequence: number
    ) => Effect.Effect<readonly Recorded[], StoreBusy | StoreBroken>;
    readonly database: DatabaseSync;
  }
>()("@rat-stack/box-modeling/sqlite-host/EventFile") {
  static readonly layer = (file: string) =>
    Layer.effect(
      EventFile,
      Effect.gen(function* openEventFile() {
        const database = yield* openFile(file);

        const query = yield* sql(() =>
          database.prepare(
            "SELECT sequence, event FROM events WHERE stream = ? AND sequence > ? ORDER BY sequence"
          )
        );

        return EventFile.of({
          file,
          database,
          since: Effect.fn("EventFile.since")((stream, sequence) =>
            sql(() => readEvents(query.all(stream, sequence)))
          ),
        });
      })
    );
}

const inTransaction =
  (database: DatabaseSync) =>
  <A, E, R>(work: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      sql(() => {
        database.exec("BEGIN IMMEDIATE");
      }),
      () => work,
      (_, exit) =>
        sql(() => {
          database.exec(Exit.isSuccess(exit) ? "COMMIT" : "ROLLBACK");
        })
    );

const unsupported = (what: string) =>
  Effect.die(new Error(`The local event file doesn't support ${what}.`));

const aggregateStore = Effect.fn("EventFile.aggregate")(function* aggregate(
  database: DatabaseSync,
  kit: AggregateKit
): Effect.fn.Return<AggregateStore, StoreBusy | StoreBroken> {
  const statements = yield* sql(() => ({
    state: database.prepare(
      "SELECT state, version FROM states WHERE stream = ?"
    ),
    receipt: database.prepare(
      "SELECT receipt FROM receipts WHERE stream = ? AND command = ?"
    ),
    putState: database.prepare(
      "INSERT INTO states (stream, state, version) VALUES (?, ?, ?) ON CONFLICT(stream) DO UPDATE SET state = excluded.state, version = excluded.version"
    ),
    putReceipt: database.prepare(
      "INSERT INTO receipts (stream, command, receipt) VALUES (?, ?, ?)"
    ),
    putEvent: database.prepare(
      "INSERT INTO events (stream, sequence, event) VALUES (?, ?, ?)"
    ),
  }));

  const gate = yield* Semaphore.make(1);
  const streamOf = (id: string) => `${kit.name}/${id}`;

  const load = (id: string) =>
    sql(() => {
      const row = statements.state.get(streamOf(id));

      return row === undefined ? { state: null, version: 0 } : readState(row);
    });

  const decide = Effect.fn("EventFile.commit")(function* decide(
    id: string,
    command: Parameters<AggregateStore["send"]>[1],
    meta: Parameters<AggregateStore["send"]>[2]
  ) {
    const stream = streamOf(id);

    const known = yield* sql(() =>
      statements.receipt.get(stream, meta.commandId)
    );

    if (known !== undefined) {
      return { _tag: "Accepted" as const, receipt: readReceipt(known).receipt };
    }

    const current = yield* load(id);
    const now = yield* Clock.currentTimeMillis;
    const result = yield* kit.handle({ id, ...current, command, now, ...meta });

    if (Predicate.isTagged(result, "Rejected")) {
      return result;
    }

    if (result.deliveries.length > 0) {
      return yield* unsupported("models that react to their own events");
    }

    const receipt = {
      stream,
      version: result.version,
      events: result.events.map(({ event }) => event),
      reply: result.reply ?? null,
    };

    yield* sql(() => {
      statements.putState.run(
        stream,
        JSON.stringify(result.state),
        result.version
      );
      statements.putReceipt.run(
        stream,
        meta.commandId,
        JSON.stringify({ ...receipt, events: [] })
      );

      for (const stored of result.events) {
        statements.putEvent.run(
          stream,
          stored.envelope.seq,
          JSON.stringify(stored.event)
        );
      }
    });

    return { _tag: "Accepted" as const, receipt };
  });

  return {
    state: (id) => gate.withPermits(1)(Effect.orDie(load(id))),
    send: (id, command, meta) =>
      decide(id, command, meta).pipe(
        inTransaction(database),
        gate.withPermits(1),
        Effect.orDie
      ),
    schedule: () => unsupported("scheduled commands"),
    unschedule: () => unsupported("scheduled commands"),
    changes: () => Stream.fromEffect(unsupported("live reads")),
    tail: () => Stream.fromEffect(unsupported("live reads")),
  };
});

export const sqlitePlatform = Layer.effect(
  Platform,
  Effect.gen(function* makeSqlitePlatform() {
    const { database } = yield* EventFile;

    return Platform.of({
      model: Effect.fn("EventFile.model")(function* host() {
        return yield* Effect.succeed<ModelHost>({
          aggregate: (_aggregate, kit) =>
            kit.targets.length === 0
              ? Effect.orDie(aggregateStore(database, kit))
              : unsupported("views and projections"),
          view: () => unsupported("views"),
          policy: () => unsupported("policies"),
          projection: () => unsupported("projections"),
          stream: () => unsupported("streams"),
        });
      }),
    });
  })
);
