import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ContactVault } from "../Contact/ContactVault.ts";
import { SwagWallStore } from "../Wall/SwagWallStore.ts";
import { ContactVaultWriter } from "./ContactVaultWriter.ts";

export interface VaultStatement {
  readonly sql: string;
  readonly parameters: readonly string[];
}

export interface VaultSqlDriver {
  readonly all: (statement: VaultStatement) => Effect.Effect<unknown>;
  readonly batch: (
    statements: readonly VaultStatement[]
  ) => Effect.Effect<void>;
}

const EnvelopeRows = Schema.Array(Schema.Struct({ envelope: Schema.String }));

const WallRows = Schema.Array(
  Schema.Struct({
    request_id: Schema.String,
    entry: Schema.String,
    digest: Schema.String,
  })
);

export const writeStatement = (
  requestId: string,
  envelope: string
): VaultStatement => ({
  sql: "INSERT OR IGNORE INTO swag_contacts (request_id, envelope) VALUES (?1, ?2)",
  parameters: [requestId, envelope],
});

export const writeEvidenceStatement = (
  requestId: string,
  envelope: string
): VaultStatement => ({
  sql: "INSERT OR IGNORE INTO swag_evidence (request_id, envelope) VALUES (?1, ?2)",
  parameters: [requestId, envelope],
});

export const forgetStatements = (requestId: string): VaultStatement[] => [
  {
    sql: "INSERT OR IGNORE INTO swag_forgotten (request_id) VALUES (?1)",
    parameters: [requestId],
  },
  {
    sql: "DELETE FROM swag_contacts WHERE request_id = ?1",
    parameters: [requestId],
  },
  {
    sql: "DELETE FROM swag_evidence WHERE request_id = ?1",
    parameters: [requestId],
  },
];

export const hideStatement = (requestId: string): VaultStatement => ({
  sql: "DELETE FROM swag_wall WHERE request_id = ?1",
  parameters: [requestId],
});

export const putWallStatement = (row: {
  readonly requestId: string;
  readonly entry: string;
  readonly digest: string;
}): VaultStatement => ({
  sql: "INSERT INTO swag_wall (request_id, entry, digest) VALUES (?1, ?2, ?3) ON CONFLICT (request_id) DO UPDATE SET entry = excluded.entry, digest = excluded.digest",
  parameters: [row.requestId, row.entry, row.digest],
});

export const listWallStatement: VaultStatement = {
  sql: "SELECT request_id, entry, digest FROM swag_wall",
  parameters: [],
};

export const readStatement = (requestId: string): VaultStatement => ({
  sql: "SELECT envelope FROM swag_contacts WHERE request_id = ?1",
  parameters: [requestId],
});

export const readEvidenceStatement = (requestId: string): VaultStatement => ({
  sql: "SELECT envelope FROM swag_evidence WHERE request_id = ?1",
  parameters: [requestId],
});

const firstEnvelope = (driver: VaultSqlDriver, statement: VaultStatement) =>
  driver.all(statement).pipe(
    Effect.flatMap((rows) =>
      Schema.decodeUnknownEffect(EnvelopeRows)(rows).pipe(Effect.orDie)
    ),
    Effect.map((decoded) => Option.fromNullishOr(decoded[0]?.envelope))
  );

export const contactVaultOf = (driver: VaultSqlDriver) =>
  ContactVault.of({
    read: Effect.fn("ContactVault.read")(function* read(requestId) {
      return yield* firstEnvelope(driver, readStatement(requestId));
    }),
    readEvidence: Effect.fn("ContactVault.readEvidence")(
      function* readEvidence(requestId) {
        return yield* firstEnvelope(driver, readEvidenceStatement(requestId));
      }
    ),
    forget: Effect.fn("ContactVault.forget")(function* forget(requestIds) {
      if (requestIds.length > 0) {
        yield* driver.batch(requestIds.flatMap(forgetStatements));
      }
    }),
  });

export const contactVaultWriterOf = (driver: Pick<VaultSqlDriver, "batch">) =>
  ContactVaultWriter.of({
    write: Effect.fn("ContactVaultWriter.write")((requestId, envelope) =>
      driver.batch([writeStatement(requestId, envelope)])
    ),
    writeQualified: Effect.fn("ContactVaultWriter.writeQualified")(
      (requestId, sealed) =>
        driver.batch([
          writeStatement(requestId, sealed.contact),
          writeEvidenceStatement(requestId, sealed.evidence),
        ])
    ),
    forget: Effect.fn("ContactVaultWriter.forget")((requestId) =>
      driver.batch([...forgetStatements(requestId), hideStatement(requestId)])
    ),
    hide: Effect.fn("ContactVaultWriter.hide")((requestId) =>
      driver.batch([hideStatement(requestId)])
    ),
  });

export const swagWallStoreOf = (driver: VaultSqlDriver) =>
  SwagWallStore.of({
    put: Effect.fn("SwagWallStore.put")((row) =>
      driver.batch([putWallStatement(row)])
    ),
    remove: Effect.fn("SwagWallStore.remove")((requestIds) =>
      requestIds.length === 0
        ? Effect.void
        : driver.batch(requestIds.map(hideStatement))
    ),
    list: Effect.fn("SwagWallStore.list")(() =>
      driver.all(listWallStatement).pipe(
        Effect.flatMap((rows) =>
          Schema.decodeUnknownEffect(WallRows)(rows).pipe(Effect.orDie)
        ),
        Effect.map((rows) =>
          rows.map((row) => ({
            requestId: row.request_id,
            entry: row.entry,
            digest: row.digest,
          }))
        )
      )
    ),
  });
