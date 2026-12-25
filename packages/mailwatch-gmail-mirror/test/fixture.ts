import { DatabaseSync } from "node:sqlite";

import { Effect, FileSystem, Path } from "effect";

const schema = `
  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    thread_id TEXT,
    internal_date INTEGER,
    labels TEXT,
    from_addr TEXT,
    to_addr TEXT,
    cc TEXT,
    subject TEXT,
    snippet TEXT,
    size INTEGER,
    attachments TEXT,
    deleted INTEGER NOT NULL DEFAULT 0,
    fetched_at INTEGER,
    arrival_seq INTEGER
  );
  CREATE UNIQUE INDEX messages_arrival ON messages(arrival_seq);
  CREATE VIRTUAL TABLE fts USING fts5(
    id UNINDEXED, subject, from_addr, to_addr, body, attachments,
    tokenize='unicode61 remove_diacritics 2'
  );
  CREATE TABLE fts_map (id TEXT PRIMARY KEY, fts_rowid INTEGER NOT NULL);
  CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT);
`;

export interface Row {
  readonly id: string;
  readonly thread?: string | null;
  readonly date: number | null;
  readonly labels?: string;
  readonly from?: string | null;
  readonly to?: string | null;
  readonly subject?: string | null;
  readonly body?: string;
  readonly parts?: readonly {
    readonly name?: string;
    readonly type?: string;
    readonly size?: number;
  }[];
  readonly deleted?: boolean;
}

export const makeMirror = Effect.fnUntraced(function* makeMirror(
  accounts: readonly string[]
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const root = yield* fs.makeTempDirectoryScoped({
    prefix: "mailwatch-gmail-mirror-",
  });

  const handles = new Map<string, DatabaseSync>();
  const file = (account: string) => path.join(root, account, "index.sqlite");

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const database of handles.values()) {
        database.close();
      }
    })
  );

  for (const account of accounts) {
    yield* fs.makeDirectory(path.join(root, account), { recursive: true });
    const database = new DatabaseSync(file(account));
    database.exec("PRAGMA journal_mode = WAL");
    database.exec("PRAGMA synchronous = OFF");
    database.exec(schema);
    handles.set(account, database);
  }

  const handle = (account: string) => {
    const database = handles.get(account);

    if (database === undefined) {
      throw new Error(`no fixture account ${account}`);
    }

    return database;
  };

  const nextSeq = (account: string) =>
    Number(
      handle(account)
        .prepare("SELECT coalesce(max(arrival_seq), 0) + 1 AS n FROM messages")
        .get()?.n
    );

  return {
    root,
    file,
    add: (account: string, row: Row) => {
      const seq = nextSeq(account);

      handle(account)
        .prepare(
          `INSERT INTO messages (id, thread_id, internal_date, labels, from_addr, to_addr, subject, attachments, deleted, arrival_seq)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          row.id,
          row.thread === undefined ? "thread-1" : row.thread,
          row.date,
          row.labels ?? "INBOX",
          row.from === undefined ? "Sender <sender@example.test>" : row.from,
          row.to === undefined ? "reader@example.test" : row.to,
          row.subject === undefined ? "Synthetic" : row.subject,
          row.parts === undefined ? null : JSON.stringify(row.parts),
          row.deleted === true ? 1 : 0,
          seq
        );

      const ftsRow = handle(account)
        .prepare("INSERT INTO fts (id, body) VALUES (?, ?)")
        .run(row.id, row.body ?? "");

      handle(account)
        .prepare("INSERT INTO fts_map (id, fts_rowid) VALUES (?, ?)")
        .run(row.id, ftsRow.lastInsertRowid);

      return seq;
    },
    relabel: (account: string, id: string, labels: string) => {
      handle(account)
        .prepare("UPDATE messages SET labels = ? WHERE id = ?")
        .run(labels, id);
    },
    rescue: (account: string, id: string, labels: string) => {
      const seq = nextSeq(account);
      handle(account)
        .prepare(
          "UPDATE messages SET labels = ?, deleted = 0, arrival_seq = ? WHERE id = ?"
        )
        .run(labels, seq, id);

      return seq;
    },
    fresh: (account: string, millis: number) => {
      handle(account)
        .prepare(
          "INSERT INTO meta (k, v) VALUES ('fresh_at', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v"
        )
        .run(String(millis / 1000));
    },
    exec: (account: string, sql: string) => {
      handle(account).exec(sql);
    },
  };
});

export type Mirror = Effect.Success<ReturnType<typeof makeMirror>>;
