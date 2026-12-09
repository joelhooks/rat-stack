import { DatabaseSync } from "node:sqlite";

import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { contactVaultOf, contactVaultWriterOf } from "../src/Vault/VaultSql.ts";
import type { VaultSqlDriver } from "../src/Vault/VaultSql.ts";

const migration = new URL("../migrations/0001_swag_vault.sql", import.meta.url)
  .pathname;

const sqliteVault = Effect.gen(function* openSqliteVault() {
  const schema = yield* (yield* FileSystem.FileSystem).readFileString(
    migration
  );

  return yield* Effect.acquireRelease(
    Effect.sync(() => {
      const database = new DatabaseSync(":memory:");

      database.exec(schema);

      return database;
    }),
    (database) =>
      Effect.sync(() => {
        database.close();
      })
  );
}).pipe(
  Effect.map((database) => {
    const driver: VaultSqlDriver = {
      all: (statement) =>
        Effect.sync(() =>
          database.prepare(statement.sql).all(...statement.parameters)
        ),
      batch: (statements) =>
        Effect.sync(() => {
          database.exec("BEGIN");

          for (const statement of statements) {
            database.prepare(statement.sql).run(...statement.parameters);
          }

          database.exec("COMMIT");
        }),
    };

    return {
      reader: contactVaultOf(driver),
      writer: contactVaultWriterOf(driver),
    };
  })
);

const requestId = (index: number) =>
  `swag_${index.toString(16).padStart(32, "0")}`;

const Op = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("write"),
    id: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
    body: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
  }),
  Schema.Struct({
    op: Schema.Literal("forget"),
    id: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
  }),
  Schema.Struct({
    op: Schema.Literal("purge"),
    ids: Schema.Array(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 }))
    ),
  }),
]);

it.effect.prop(
  "the vault keeps the first envelope written for an id and never takes one back after the id is forgotten",
  { ops: Arbitrary.schema(Schema.Array(Op)) },
  ({ ops }) =>
    Effect.scoped(
      Effect.gen(function* replayVault() {
        const { reader, writer } = yield* sqliteVault;
        const kept = new Map<number, string>();
        const forgotten = new Set<number>();

        for (const step of ops) {
          if (step.op === "write") {
            const envelope = JSON.stringify({ body: step.body });

            yield* writer.write(requestId(step.id), envelope);

            if (!forgotten.has(step.id) && !kept.has(step.id)) {
              kept.set(step.id, envelope);
            }
          }

          if (step.op === "forget") {
            yield* writer.forget(requestId(step.id));
            kept.delete(step.id);
            forgotten.add(step.id);
          }

          if (step.op === "purge") {
            yield* reader.forget(step.ids.map(requestId));

            for (const id of step.ids) {
              kept.delete(id);
              forgotten.add(id);
            }
          }

          for (const id of [0, 1, 2, 3]) {
            expect(
              Option.getOrUndefined(yield* reader.read(requestId(id)))
            ).toBe(kept.get(id));
          }
        }
      })
    ).pipe(Effect.provide(NodeServices.layer)),
  { arbitrary: { runs: 200 } }
);

const idCharacters = [
  "0",
  "9",
  "a",
  "f",
  "g",
  "z",
  "A",
  "F",
  "-",
  "_",
  " ",
  "*",
  "[",
] as const;

const hexCharacters = ["0", "1", "5", "9", "a", "c", "f"] as const;

const tailOf = (
  characters: typeof idCharacters | typeof hexCharacters,
  length: number
) =>
  Schema.Array(Schema.Literals(characters)).check(
    Schema.isMinLength(length),
    Schema.isMaxLength(length)
  );

const IdTail = Schema.Union([
  tailOf(idCharacters, 32),
  tailOf(hexCharacters, 31),
  tailOf(hexCharacters, 32),
  tailOf(hexCharacters, 33),
]);

const insertions = [
  "INSERT INTO swag_contacts (request_id, envelope) VALUES (?, '{}')",
  "INSERT INTO swag_forgotten (request_id) VALUES (?)",
];

it.effect.prop(
  "both vault tables take an id only when it is swag_ and 32 lowercase hex characters",
  { tail: Arbitrary.schema(IdTail) },
  ({ tail }) =>
    Effect.scoped(
      Effect.gen(function* checkIds() {
        const schema = yield* (yield* FileSystem.FileSystem).readFileString(
          migration
        );

        const database = yield* Effect.acquireRelease(
          Effect.sync(() => new DatabaseSync(":memory:")),
          (opened) =>
            Effect.sync(() => {
              opened.close();
            })
        );

        database.exec(schema);

        const id = `swag_${tail.join("")}`;
        const accepted: boolean[] = [];

        for (const sql of insertions) {
          accepted.push(
            yield* Effect.try(() => database.prepare(sql).run(id)).pipe(
              Effect.match({ onFailure: () => false, onSuccess: () => true })
            )
          );
        }

        const wellFormed = /^swag_[0-9a-f]{32}$/u.test(id);

        expect(accepted).toEqual([wellFormed, wellFormed]);
      })
    ).pipe(Effect.provide(NodeServices.layer)),
  { arbitrary: { runs: 300 } }
);
