// @effect-diagnostics nodeBuiltinImport:off -- Node runtime adapter uses built-in node:sqlite for atomic WAL admission persistence.
import { DatabaseSync } from "node:sqlite";

import { Clock, Effect, FileSystem, Layer, Option, Path, Schema } from "effect";

import {
  AdmissionLedger,
  applyClaimTransition,
  applyCompleteTransition,
  applyFailTransition,
} from "./admission.js";
import type {
  ClaimAdmissionInput,
  CompleteAdmissionInput,
  FailAdmissionInput,
} from "./admission.js";
import { AdmissionStorageError } from "./errors/index.js";
import { ReceiptSink } from "./receipt-sink.js";
import type { AdmissionRecord, RoutingReceipt } from "./schema.js";
import {
  AdmissionKeySchema,
  AdmissionStatusSchema,
  LaneAverageAuditSchema,
  NonNegativeIntSchema,
  PinnedModelIdSchema,
  admissionKeyString,
} from "./schema.js";

const decodeAdmissionKey = Schema.decodeEffect(AdmissionKeySchema);

const decodeMaxPairs = Schema.decodeEffect(NonNegativeIntSchema);

const StoredAdmissionRowSchema = Schema.Struct({
  claimed_at: Schema.Int,
  context_revision: Schema.NonEmptyString,
  failure_tag: Schema.NullOr(Schema.String),
  model: PinnedModelIdSchema,
  outcome_json: Schema.NullOr(Schema.String),
  question_set_version: Schema.NonEmptyString,
  request_ids_json: Schema.String,
  source_revision: Schema.NonEmptyString,
  status: AdmissionStatusSchema,
  updated_at: Schema.Int,
});

const StoredPassRowSchema = Schema.Struct({
  claimed: NonNegativeIntSchema,
  deferred: NonNegativeIntSchema,
});

const RequestIdsJsonSchema = Schema.fromJsonString(Schema.Array(Schema.String));

const OutcomeJsonSchema = Schema.fromJsonString(LaneAverageAuditSchema);

const TableColumnsSchema = Schema.Array(Schema.Struct({ name: Schema.String }));

const decodeStoredRow = Schema.decodeUnknownSync(StoredAdmissionRowSchema);

const decodePassRow = Schema.decodeUnknownSync(StoredPassRowSchema);

const decodeRequestIds = Schema.decodeUnknownSync(RequestIdsJsonSchema);

const decodeOutcome = Schema.decodeUnknownSync(OutcomeJsonSchema);

const decodeTableColumns = Schema.decodeUnknownSync(TableColumnsSchema);

export interface SqliteAdmissionLedgerConfig {
  readonly path: string;
  readonly timeoutMs?: number;
}

const DEFAULT_SQLITE_TIMEOUT_MS = 10_000;

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS judge_admissions (
    identity TEXT PRIMARY KEY NOT NULL,
    source_revision TEXT NOT NULL,
    context_revision TEXT NOT NULL,
    question_set_version TEXT NOT NULL,
    status TEXT NOT NULL,
    claimed_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    failure_tag TEXT,
    request_ids_json TEXT NOT NULL,
    model TEXT,
    outcome_json TEXT
  );
  CREATE TABLE IF NOT EXISTS judge_passes (
    pass_id TEXT PRIMARY KEY NOT NULL,
    claimed INTEGER NOT NULL,
    deferred INTEGER NOT NULL
  );
`;

const rowToRecord = (
  row: typeof StoredAdmissionRowSchema.Type
): AdmissionRecord => ({
  claimedAt: row.claimed_at,
  failureTag: row.failure_tag,
  key: {
    contextRevision: row.context_revision,
    model: row.model,
    questionSetVersion: row.question_set_version,
    sourceRevision: row.source_revision,
  },
  outcome: row.outcome_json === null ? null : decodeOutcome(row.outcome_json),
  requestIds: [...decodeRequestIds(row.request_ids_json)],
  status: row.status,
  updatedAt: row.updated_at,
});

const readRecordSync = (
  db: DatabaseSync,
  identity: string
): Option.Option<AdmissionRecord> => {
  const raw = db
    .prepare(
      `SELECT source_revision, context_revision, question_set_version, status,
              claimed_at, updated_at, failure_tag, request_ids_json,
              model, outcome_json
       FROM judge_admissions
       WHERE identity = ?`
    )
    .get(identity);

  if (raw === undefined) {
    return Option.none();
  }

  return Option.some(rowToRecord(decodeStoredRow(raw)));
};

const readPassSync = (db: DatabaseSync, passId: string) => {
  const raw = db
    .prepare("SELECT claimed, deferred FROM judge_passes WHERE pass_id = ?")
    .get(passId);

  if (raw === undefined) {
    return { claimed: 0, deferred: 0 };
  }

  return decodePassRow(raw);
};

const writeRecordSync = (
  db: DatabaseSync,
  identity: string,
  record: AdmissionRecord
): void => {
  db.prepare(
    `INSERT INTO judge_admissions (
       identity, source_revision, context_revision, question_set_version,
       status, claimed_at, updated_at, failure_tag, request_ids_json,
       model, outcome_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(identity) DO UPDATE SET
       status = excluded.status,
       updated_at = excluded.updated_at,
       failure_tag = excluded.failure_tag,
       request_ids_json = excluded.request_ids_json,
       outcome_json = excluded.outcome_json`
  ).run(
    identity,
    record.key.sourceRevision,
    record.key.contextRevision,
    record.key.questionSetVersion,
    record.status,
    record.claimedAt,
    record.updatedAt,
    record.failureTag,
    JSON.stringify(record.requestIds),
    record.key.model,
    record.outcome === null ? null : JSON.stringify(record.outcome)
  );
};

const writePassSync = (
  db: DatabaseSync,
  passId: string,
  claimed: number,
  deferred: number
): void => {
  db.prepare(
    `INSERT INTO judge_passes (pass_id, claimed, deferred)
     VALUES (?, ?, ?)
     ON CONFLICT(pass_id) DO UPDATE SET
       claimed = excluded.claimed,
       deferred = excluded.deferred`
  ).run(passId, claimed, deferred);
};

const withImmediateTx = <A>(db: DatabaseSync, body: () => A): A => {
  db.exec("BEGIN IMMEDIATE");

  try {
    const result = body();
    db.exec("COMMIT");

    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
};

const missingAdmissionColumns = (db: DatabaseSync): readonly string[] => {
  const present = new Set(
    decodeTableColumns(
      db.prepare("PRAGMA table_info(judge_admissions)").all()
    ).map(({ name }) => name)
  );

  return ["model", "outcome_json"].filter((name) => !present.has(name));
};

const addMissingAdmissionColumns = (db: DatabaseSync): void => {
  if (missingAdmissionColumns(db).length === 0) {
    return;
  }

  withImmediateTx(db, () => {
    for (const name of missingAdmissionColumns(db)) {
      db.exec(`ALTER TABLE judge_admissions ADD COLUMN ${name} TEXT`);
    }
  });
};

export const sqliteAdmissionLedgerLayer = (
  config: SqliteAdmissionLedgerConfig
): Layer.Layer<
  AdmissionLedger,
  AdmissionStorageError,
  FileSystem.FileSystem | Path.Path
> =>
  Layer.effect(
    AdmissionLedger,
    Effect.gen(function* makeSqliteLedger() {
      const fs = yield* FileSystem.FileSystem;
      const pathService = yield* Path.Path;
      const timeoutMs = config.timeoutMs ?? DEFAULT_SQLITE_TIMEOUT_MS;

      if (config.path !== ":memory:") {
        const dir = pathService.dirname(config.path);
        yield* fs.makeDirectory(dir, { mode: 0o700, recursive: true }).pipe(
          Effect.mapError(
            (error) =>
              new AdmissionStorageError({
                identity: config.path,
                operation: "open",
                reason: error.message,
              })
          )
        );
      }

      const db = yield* Effect.acquireRelease(
        Effect.try({
          catch: (cause) =>
            new AdmissionStorageError({
              identity: config.path,
              operation: "open",
              reason: cause instanceof Error ? cause.message : String(cause),
            }),
          try: () => {
            const database = new DatabaseSync(config.path, {
              timeout: timeoutMs,
            });

            if (config.path !== ":memory:") {
              database.exec("PRAGMA journal_mode = WAL;");
              database.exec("PRAGMA synchronous = FULL;");
            }

            database.exec(SCHEMA_SQL);
            addMissingAdmissionColumns(database);

            return database;
          },
        }),
        (database) =>
          Effect.sync(() => {
            database.close();
          })
      );

      if (config.path !== ":memory:") {
        yield* fs.chmod(config.path, 0o600).pipe(
          Effect.mapError(
            (error) =>
              new AdmissionStorageError({
                identity: config.path,
                operation: "open",
                reason: error.message,
              })
          )
        );
      }

      return AdmissionLedger.of({
        claim: Effect.fn("SqliteAdmissionLedger.claim")(function* claim(
          input: ClaimAdmissionInput
        ) {
          const key = yield* decodeAdmissionKey(input.key).pipe(
            Effect.mapError(
              (error) =>
                new AdmissionStorageError({
                  identity: input.key.sourceRevision,
                  operation: "claim",
                  reason: error.message,
                })
            )
          );

          const identity = admissionKeyString(key);

          const maxPairsPerPass = yield* decodeMaxPairs(
            input.maxPairsPerPass
          ).pipe(
            Effect.mapError(
              (error) =>
                new AdmissionStorageError({
                  identity,
                  operation: "claim",
                  reason: error.message,
                })
            )
          );

          const now = yield* Clock.currentTimeMillis;

          return yield* Effect.try({
            catch: (cause) =>
              new AdmissionStorageError({
                identity,
                operation: "claim",
                reason: cause instanceof Error ? cause.message : String(cause),
              }),
            try: () =>
              withImmediateTx(db, () => {
                const record = readRecordSync(db, identity);
                const pass = readPassSync(db, input.passId);

                const write = applyClaimTransition(
                  {
                    passClaimed: pass.claimed,
                    passDeferred: pass.deferred,
                    record,
                  },
                  key,
                  maxPairsPerPass,
                  now
                );

                if (write.nextRecord !== undefined) {
                  writeRecordSync(db, identity, write.nextRecord);
                }

                if (
                  write.nextPassClaimed !== undefined ||
                  write.nextPassDeferred !== undefined
                ) {
                  writePassSync(
                    db,
                    input.passId,
                    write.nextPassClaimed ?? pass.claimed,
                    write.nextPassDeferred ?? pass.deferred
                  );
                }

                return write.result;
              }),
          });
        }),
        complete: Effect.fn("SqliteAdmissionLedger.complete")(
          function* complete(input: CompleteAdmissionInput) {
            const key = yield* decodeAdmissionKey(input.key).pipe(
              Effect.mapError(
                (error) =>
                  new AdmissionStorageError({
                    identity: input.key.sourceRevision,
                    operation: "complete",
                    reason: error.message,
                  })
              )
            );

            const identity = admissionKeyString(key);
            const now = yield* Clock.currentTimeMillis;

            const maybeUpdated = yield* Effect.try({
              catch: (cause) =>
                new AdmissionStorageError({
                  identity,
                  operation: "complete",
                  reason:
                    cause instanceof Error ? cause.message : String(cause),
                }),
              try: () =>
                withImmediateTx(db, () => {
                  const record = readRecordSync(db, identity);

                  const write = applyCompleteTransition(
                    { passClaimed: 0, passDeferred: 0, record },
                    input.outcome,
                    input.requestIds,
                    now
                  );

                  if (write === null) {
                    return null;
                  }

                  if (write.nextRecord !== undefined) {
                    writeRecordSync(db, identity, write.nextRecord);
                  }

                  return write.result;
                }),
            });

            if (maybeUpdated === null) {
              return yield* new AdmissionStorageError({
                identity,
                operation: "complete",
                reason: "Cannot complete an unclaimed admission identity",
              });
            }

            return maybeUpdated;
          }
        ),
        fail: Effect.fn("SqliteAdmissionLedger.fail")(function* fail(
          input: FailAdmissionInput
        ) {
          const key = yield* decodeAdmissionKey(input.key).pipe(
            Effect.mapError(
              (error) =>
                new AdmissionStorageError({
                  identity: input.key.sourceRevision,
                  operation: "fail",
                  reason: error.message,
                })
            )
          );

          const identity = admissionKeyString(key);
          const now = yield* Clock.currentTimeMillis;

          const maybeUpdated = yield* Effect.try({
            catch: (cause) =>
              new AdmissionStorageError({
                identity,
                operation: "fail",
                reason: cause instanceof Error ? cause.message : String(cause),
              }),
            try: () =>
              withImmediateTx(db, () => {
                const record = readRecordSync(db, identity);

                const write = applyFailTransition(
                  { passClaimed: 0, passDeferred: 0, record },
                  input.failureTag,
                  input.requestIds,
                  now
                );

                if (write === null) {
                  return null;
                }

                if (write.nextRecord !== undefined) {
                  writeRecordSync(db, identity, write.nextRecord);
                }

                return write.result;
              }),
          });

          if (maybeUpdated === null) {
            return yield* new AdmissionStorageError({
              identity,
              operation: "fail",
              reason: "Cannot fail an unclaimed admission identity",
            });
          }

          return maybeUpdated;
        }),
        passStats: Effect.fn("SqliteAdmissionLedger.passStats")(
          function* passStats(passId: string) {
            return yield* Effect.try({
              catch: (cause) =>
                new AdmissionStorageError({
                  identity: passId,
                  operation: "passStats",
                  reason:
                    cause instanceof Error ? cause.message : String(cause),
                }),
              try: () => {
                const pass = readPassSync(db, passId);

                return {
                  claimed: pass.claimed,
                  deferred: pass.deferred,
                  passId,
                };
              },
            });
          }
        ),
        read: Effect.fn("SqliteAdmissionLedger.read")(function* read(key) {
          const decoded = yield* decodeAdmissionKey(key).pipe(
            Effect.mapError(
              (error) =>
                new AdmissionStorageError({
                  identity: key.sourceRevision,
                  operation: "read",
                  reason: error.message,
                })
            )
          );

          const identity = admissionKeyString(decoded);

          return yield* Effect.try({
            catch: (cause) =>
              new AdmissionStorageError({
                identity,
                operation: "read",
                reason: cause instanceof Error ? cause.message : String(cause),
              }),
            try: () => readRecordSync(db, identity),
          });
        }),
      });
    })
  );

export interface FileReceiptSinkConfig {
  readonly path: string;
}

export const fileReceiptSinkLayer = (
  config: FileReceiptSinkConfig
): Layer.Layer<
  ReceiptSink,
  AdmissionStorageError,
  FileSystem.FileSystem | Path.Path
> =>
  Layer.effect(
    ReceiptSink,
    Effect.gen(function* makeFileReceiptSink() {
      const fs = yield* FileSystem.FileSystem;
      const pathService = yield* Path.Path;
      const dir = pathService.dirname(config.path);

      yield* fs.makeDirectory(dir, { mode: 0o700, recursive: true }).pipe(
        Effect.mapError(
          (error) =>
            new AdmissionStorageError({
              identity: config.path,
              operation: "writeReceipt",
              reason: error.message,
            })
        )
      );

      const record = Effect.fn("FileReceiptSink.record")(function* record(
        receipt: RoutingReceipt
      ) {
        const line = `${JSON.stringify(receipt)}\n`;

        yield* fs.writeFileString(config.path, line, { flag: "a" }).pipe(
          Effect.andThen(fs.chmod(config.path, 0o600)),
          Effect.mapError(
            (error) =>
              new AdmissionStorageError({
                identity: receipt.sourceRevision,
                operation: "writeReceipt",
                reason: error.message,
              })
          )
        );
      });

      return ReceiptSink.of({ record });
    })
  );
