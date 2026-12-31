import { DatabaseSync } from "node:sqlite";

import { expect } from "@effect/vitest";
import { Effect, FileSystem, Schema } from "effect";

const has = (db: DatabaseSync, table: string) =>
  db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
    .get(table) !== undefined;

const root = ".alchemy/local";

class StorageUnreadable extends Schema.TaggedError<
  StorageUnreadable,
  { readonly brand: unique symbol }
>()("StorageUnreadable", { file: Schema.String, cause: Schema.Defect() }) {}

const entries = Effect.fnUntraced(function* entries(directory: string) {
  const fs = yield* FileSystem.FileSystem;

  return (yield* fs.exists(directory))
    ? yield* fs.readDirectory(directory)
    : [];
});

export const trackStorage = Effect.gen(function* trackStorage() {
  const before = new Set(yield* entries(root));

  return Effect.fnUntraced(function* inspect() {
    const folders = (yield* entries(root)).filter(
      (name) =>
        !before.has(name) &&
        (name.endsWith("-BurnerMailbox") || name.endsWith("-CallerIndex"))
    );

    expect(folders).toHaveLength(2);
    const addresses: string[] = [];
    const mailboxes: string[] = [];
    const totals = { alarms: 0, messages: 0 };

    for (const folder of folders) {
      const path = `${root}/${folder}`;
      const files = yield* entries(path);

      for (const file of files.filter((name) => name.endsWith(".sqlite"))) {
        const read = <A>(work: () => A) =>
          Effect.try({
            try: work,
            catch: (cause) => new StorageUnreadable({ file, cause }),
          });

        yield* Effect.acquireUseRelease(
          read(
            () =>
              new DatabaseSync(`${path}/${file}`, {
                readOnly: true,
                timeout: 2000,
              })
          ),
          (db) =>
            read(() => {
              if (has(db, "mailbox")) {
                for (const row of db
                  .prepare("SELECT address_id FROM mailbox")
                  .all()) {
                  mailboxes.push(String(row.address_id));
                }
              }

              if (has(db, "messages")) {
                totals.messages += Number(
                  db.prepare("SELECT COUNT(*) AS n FROM messages").get()?.n
                );
              }

              if (has(db, "addresses")) {
                for (const row of db
                  .prepare("SELECT address_id FROM addresses")
                  .all()) {
                  addresses.push(String(row.address_id));
                }
              }

              if (has(db, "_cf_ALARM")) {
                totals.alarms += Number(
                  db.prepare("SELECT COUNT(*) AS n FROM _cf_ALARM").get()?.n
                );
              }
            }),
          (db) =>
            Effect.sync(() => {
              db.close();
            })
        );
      }
    }

    return { addresses, mailboxes, ...totals };
  });
});
