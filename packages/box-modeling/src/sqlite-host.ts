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
import { Hex } from "effect/encoding";

import { CommandReused, StoreBroken, StoreBusy } from "./store-failures.js";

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
      digest: Schema.optionalKey(Schema.String),
    })
  ),
});

const RulesRow = Schema.Struct({ user_version: Schema.Natural });

const EventRow = Schema.Struct({
  sequence: Schema.Natural,
  event: Schema.fromJsonString(Schema.Json),
});

const readState = Schema.decodeUnknownSync(StateRow);

const readReceipt = Schema.decodeUnknownSync(ReceiptRow);

const readRules = Schema.decodeUnknownSync(RulesRow);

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

const underRules = (database: DatabaseSync, rules: number) => {
  const known = () =>
    readRules(database.prepare("PRAGMA user_version").get()).user_version;

  if (known() > rules) {
    throw new Error("A newer version of these tools has written this file.");
  }

  if (known() < rules) {
    database.exec("BEGIN IMMEDIATE");
    database.exec(
      known() < rules
        ? `DELETE FROM states; PRAGMA user_version = ${rules}; COMMIT`
        : "COMMIT"
    );
  }
};

export interface FileUse {
  readonly file: string;
  readonly rules: number;
  readonly writer: string;
}

const openFile = ({ file, rules }: FileUse) =>
  Effect.acquireRelease(
    sql(() => {
      const database = new DatabaseSync(file, { timeout: BUSY_MS });

      database.exec(tables);
      underRules(database, rules);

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
    readonly writer: string;
    readonly since: (
      stream: string,
      sequence: number
    ) => Effect.Effect<readonly Recorded[], StoreBusy | StoreBroken>;
    readonly database: DatabaseSync;
  }
>()("@rat-stack/box-modeling/sqlite-host/EventFile") {
  static readonly layer = (use: FileUse) =>
    Layer.effect(
      EventFile,
      Effect.gen(function* openEventFile() {
        const database = yield* openFile(use);

        const query = yield* sql(() =>
          database.prepare(
            "SELECT sequence, event FROM events WHERE stream = ? AND sequence > ? ORDER BY sequence"
          )
        );

        return EventFile.of({
          writer: use.writer,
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
          try {
            database.exec(Exit.isSuccess(exit) ? "COMMIT" : "ROLLBACK");
          } finally {
            if (database.isTransaction) {
              database.exec("ROLLBACK");
            }
          }
        })
    );

const encoder = new TextEncoder();

const digestOf = (text: string) =>
  Effect.promise(() =>
    crypto.subtle.digest("SHA-256", encoder.encode(text))
  ).pipe(Effect.map((bytes) => Hex.encode(new Uint8Array(bytes))));

const unsupported = (what: string) =>
  Effect.die(new Error(`The local event file doesn't support ${what}.`));

const aggregateStore = Effect.fn("EventFile.aggregate")(function* aggregate(
  database: DatabaseSync,
  writer: string,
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
    fillState: database.prepare(
      "INSERT OR IGNORE INTO states (stream, state, version) VALUES (?, ?, ?)"
    ),
    putReceipt: database.prepare(
      "INSERT INTO receipts (stream, command, receipt) VALUES (?, ?, ?)"
    ),
    events: database.prepare(
      "SELECT sequence, event FROM events WHERE stream = ? ORDER BY sequence"
    ),
    putEvent: database.prepare(
      "INSERT INTO events (stream, sequence, event) VALUES (?, ?, ?)"
    ),
  }));

  const gate = yield* Semaphore.make(1);
  const streamOf = (id: string) => `${kit.name}/${id}`;

  const load = Effect.fnUntraced(function* load(id: string) {
    const row = yield* sql(() => statements.state.get(streamOf(id)));

    if (row !== undefined) {
      return yield* sql(() => readState(row));
    }

    const past = yield* sql(() =>
      readEvents(statements.events.all(streamOf(id)))
    );

    if (past.length === 0) {
      return { state: null, version: 0 };
    }

    const { state } = yield* kit.seed({
      id,
      state: null,
      version: 0,
      events: past.map(({ event }) => event),
      commandId: "rebuilt",
      now: yield* Clock.currentTimeMillis,
    });

    const version = past.at(-1)?.sequence ?? 0;

    yield* sql(() =>
      statements.fillState.run(streamOf(id), JSON.stringify(state), version)
    );

    return { state, version };
  });

  const decide = Effect.fn("EventFile.commit")(function* decide(
    id: string,
    command: Parameters<AggregateStore["send"]>[1],
    meta: Parameters<AggregateStore["send"]>[2],
    digest: string
  ) {
    const stream = streamOf(id);

    const known = yield* sql(() =>
      statements.receipt.get(stream, meta.commandId)
    );

    if (known !== undefined) {
      const { receipt } = readReceipt(known);

      return (receipt.digest ?? digest) === digest
        ? { _tag: "Accepted" as const, receipt }
        : yield* new CommandReused({ command: meta.commandId });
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
        JSON.stringify({ ...receipt, events: [], digest })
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
    send: Effect.fnUntraced(function* send(id, command, meta) {
      const digest = yield* digestOf(JSON.stringify([writer, command]));

      return yield* decide(id, command, meta, digest).pipe(
        inTransaction(database),
        gate.withPermits(1),
        Effect.orDie
      );
    }),
    schedule: () => unsupported("scheduled commands"),
    unschedule: () => unsupported("scheduled commands"),
    changes: () => Stream.fromEffect(unsupported("live reads")),
    tail: () => Stream.fromEffect(unsupported("live reads")),
  };
});

export const sqlitePlatform = Layer.effect(
  Platform,
  Effect.gen(function* makeSqlitePlatform() {
    const { database, writer } = yield* EventFile;

    return Platform.of({
      model: Effect.fn("EventFile.model")(function* host() {
        return yield* Effect.succeed<ModelHost>({
          aggregate: (_aggregate, kit) =>
            kit.targets.length === 0
              ? Effect.orDie(aggregateStore(database, writer, kit))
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
