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

import {
  CommandReused,
  OutdatedTools,
  StoreBroken,
  StoreBusy,
} from "./store-failures.js";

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

const isOutdated = Schema.is(OutdatedTools);

const refusalOf = (cause: unknown) =>
  isLocked(cause)
    ? new StoreBusy({ waitedMs: BUSY_MS })
    : new StoreBroken({ cause });

const sql = <A>(operation: () => A) =>
  Effect.try({
    try: operation,
    catch: (cause) => (isOutdated(cause) ? cause : refusalOf(cause)),
  });

const rulesOf = (database: DatabaseSync) =>
  readRules(database.prepare("PRAGMA user_version").get()).user_version;

const holdRules = (database: DatabaseSync, mine: number) => {
  const file = rulesOf(database);

  if (file !== mine) {
    throw new OutdatedTools({ file, mine });
  }
};

const underRules = (database: DatabaseSync, rules: number) => {
  if (rulesOf(database) < rules) {
    database.exec("BEGIN IMMEDIATE");

    if (rulesOf(database) < rules) {
      database.exec(`DELETE FROM states; PRAGMA user_version = ${rules}`);
    }

    database.exec("COMMIT");
  }

  holdRules(database, rules);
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
    readonly use: FileUse;
    readonly since: (
      stream: string,
      sequence: number
    ) => Effect.Effect<
      readonly Recorded[],
      StoreBusy | StoreBroken | OutdatedTools
    >;
    readonly database: DatabaseSync;
    readonly gate: Semaphore.Semaphore;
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
          use,
          database,
          gate: yield* Semaphore.make(1),
          since: Effect.fn("EventFile.since")((stream, sequence) =>
            sql(() => {
              const rows = readEvents(query.all(stream, sequence));

              holdRules(database, use.rules);

              return rows;
            })
          ),
        });
      })
    );
}

const withoutPause = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.contextWith((context: Context.Context<R>) =>
    Effect.suspend(() => Effect.runSyncExitWith(context)(work))
  );

const inTransaction =
  (database: DatabaseSync, rules: number) =>
  <A, E, R>(work: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      sql(() => {
        database.exec("BEGIN IMMEDIATE");
      }),
      () =>
        sql(() => {
          holdRules(database, rules);
        }).pipe(Effect.andThen(withoutPause(work))),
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
  gate: Semaphore.Semaphore,
  { rules, writer }: FileUse,
  kit: AggregateKit
): Effect.fn.Return<AggregateStore, StoreBusy | StoreBroken | OutdatedTools> {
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
    events: database.prepare(
      "SELECT sequence, event FROM events WHERE stream = ? ORDER BY sequence"
    ),
    putEvent: database.prepare(
      "INSERT INTO events (stream, sequence, event) VALUES (?, ?, ?)"
    ),
  }));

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

    const { state } = yield* kit
      .seed({
        id,
        state: null,
        version: 0,
        events: past.map(({ event }) => event),
        commandId: "rebuilt",
        now: yield* Clock.currentTimeMillis,
      })
      .pipe(
        Effect.catchCause((cause) => Effect.fail(new StoreBroken({ cause })))
      );

    const version = past.at(-1)?.sequence ?? 0;

    yield* sql(() =>
      statements.putState.run(streamOf(id), JSON.stringify(state), version)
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
    state: Effect.fnUntraced(
      function* state(id) {
        const row = yield* sql(() => {
          const found = statements.state.get(streamOf(id));

          holdRules(database, rules);

          return found;
        });

        return row === undefined
          ? yield* load(id).pipe(inTransaction(database, rules))
          : yield* sql(() => readState(row));
      },
      gate.withPermits(1),
      Effect.orDie
    ),
    send: Effect.fnUntraced(function* send(id, command, meta) {
      const digest = yield* digestOf(JSON.stringify([writer, command]));

      return yield* decide(id, command, meta, digest).pipe(
        inTransaction(database, rules),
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
    const { database, gate, use } = yield* EventFile;

    return Platform.of({
      model: Effect.fn("EventFile.model")(function* host() {
        return yield* Effect.succeed<ModelHost>({
          aggregate: (_aggregate, kit) =>
            kit.targets.length === 0
              ? Effect.orDie(aggregateStore(database, gate, use, kit))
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
