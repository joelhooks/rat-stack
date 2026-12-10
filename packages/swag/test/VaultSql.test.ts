import { DatabaseSync } from "node:sqlite";

import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  contactVaultOf,
  contactVaultWriterOf,
  swagWallStoreOf,
} from "../src/Vault/VaultSql.ts";
import type { VaultSqlDriver } from "../src/Vault/VaultSql.ts";

const vaultMigration = new URL(
  "../migrations/0001_swag_vault.sql",
  import.meta.url
).pathname;

const wallMigration = new URL(
  "../migrations/0002_swag_evidence_and_wall.sql",
  import.meta.url
).pathname;

const readMigrations = Effect.gen(function* readAllMigrations() {
  const fs = yield* FileSystem.FileSystem;
  const vault = yield* fs.readFileString(vaultMigration);
  const wall = yield* fs.readFileString(wallMigration);

  return `${vault}\n${wall}`;
});

const sqliteVault = Effect.gen(function* openSqliteVault() {
  const schema = yield* readMigrations;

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
      wall: swagWallStoreOf(driver),
    };
  })
);

const requestId = (index: number) =>
  `swag_${index.toString(16).padStart(32, "0")}`;

const VaultId = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 }));

const Op = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("write"),
    id: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
    body: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
  }),
  Schema.Struct({
    op: Schema.Literal("writeQualified"),
    id: VaultId,
    body: VaultId,
  }),
  Schema.Struct({ op: Schema.Literal("publish"), id: VaultId, body: VaultId }),
  Schema.Struct({ op: Schema.Literal("hide"), id: VaultId }),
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
  "the vault keeps the first contact and evidence written for an id, never takes either back after the id is forgotten, keeps a wall row through a purge, and drops it when hidden or withdrawn",
  { ops: Arbitrary.schema(Schema.Array(Op)) },
  ({ ops }) =>
    Effect.scoped(
      Effect.gen(function* replayVault() {
        const { reader, writer, wall } = yield* sqliteVault;
        const kept = new Map<number, string>();
        const evidence = new Map<number, string>();
        const shown = new Map<number, string>();
        const forgotten = new Set<number>();

        for (const step of ops) {
          if (step.op === "writeQualified") {
            const contact = JSON.stringify({ body: step.body });
            const sealed = JSON.stringify({ evidence: step.body });

            yield* writer.writeQualified(requestId(step.id), {
              contact,
              evidence: sealed,
            });

            if (!forgotten.has(step.id)) {
              if (!kept.has(step.id)) {
                kept.set(step.id, contact);
              }

              if (!evidence.has(step.id)) {
                evidence.set(step.id, sealed);
              }
            }
          }

          if (step.op === "publish") {
            const entry = JSON.stringify({ excerpt: step.body });

            yield* wall.put({
              requestId: requestId(step.id),
              entry,
              digest: "a".repeat(64),
            });
            shown.set(step.id, entry);
          }

          if (step.op === "hide") {
            yield* writer.hide(requestId(step.id));
            shown.delete(step.id);
          }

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
            evidence.delete(step.id);
            shown.delete(step.id);
            forgotten.add(step.id);
          }

          if (step.op === "purge") {
            yield* reader.forget(step.ids.map(requestId));

            for (const id of step.ids) {
              kept.delete(id);
              evidence.delete(id);
              forgotten.add(id);
            }
          }

          for (const id of [0, 1, 2, 3]) {
            expect(
              Option.getOrUndefined(yield* reader.read(requestId(id)))
            ).toBe(kept.get(id));
            expect(
              Option.getOrUndefined(yield* reader.readEvidence(requestId(id)))
            ).toBe(evidence.get(id));
          }

          expect(
            Object.fromEntries(
              (yield* wall.list()).map((row) => [row.requestId, row.entry])
            )
          ).toEqual(
            Object.fromEntries(
              [...shown].map(([id, entry]) => [requestId(id), entry])
            )
          );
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
  "INSERT INTO swag_evidence (request_id, envelope) VALUES (?, '{}')",
  `INSERT INTO swag_wall (request_id, entry, digest) VALUES (?, '{}', '${"a".repeat(64)}')`,
];

it.effect.prop(
  "every vault table takes an id only when it is swag_ and 32 lowercase hex characters",
  { tail: Arbitrary.schema(IdTail) },
  ({ tail }) =>
    Effect.scoped(
      Effect.gen(function* checkIds() {
        const schema = yield* readMigrations;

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
            Exit.isSuccess(
              yield* Effect.exit(
                Effect.sync(() => database.prepare(sql).run(id))
              )
            )
          );
        }

        const wellFormed = /^swag_[0-9a-f]{32}$/u.test(id);

        expect(accepted).toEqual(insertions.map(() => wellFormed));
      })
    ).pipe(Effect.provide(NodeServices.layer)),
  { arbitrary: { runs: 300 } }
);
