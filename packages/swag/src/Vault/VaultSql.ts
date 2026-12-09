import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ContactVault } from "../Contact/ContactVault.ts";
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

export const writeStatement = (
  requestId: string,
  envelope: string
): VaultStatement => ({
  sql: "INSERT OR IGNORE INTO swag_contacts (request_id, envelope) VALUES (?1, ?2)",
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
];

export const readStatement = (requestId: string): VaultStatement => ({
  sql: "SELECT envelope FROM swag_contacts WHERE request_id = ?1",
  parameters: [requestId],
});

export const contactVaultOf = (driver: VaultSqlDriver) =>
  ContactVault.of({
    read: Effect.fn("ContactVault.read")(function* read(requestId) {
      const rows = yield* driver.all(readStatement(requestId));

      const decoded = yield* Schema.decodeUnknownEffect(EnvelopeRows)(
        rows
      ).pipe(Effect.orDie);

      return Option.fromNullishOr(decoded[0]?.envelope);
    }),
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
    forget: Effect.fn("ContactVaultWriter.forget")((requestId) =>
      driver.batch(forgetStatements(requestId))
    ),
  });
