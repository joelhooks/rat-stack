import { contactVaultWriterOf } from "@rat-stack/swag/Vault/VaultSql";
import { Effect, Predicate, Schema } from "effect";

export interface D1Statement {
  readonly bind: (...values: readonly string[]) => D1Statement;
}

export interface D1Binding {
  readonly prepare: (sql: string) => D1Statement;
  readonly batch: (
    statements: readonly D1Statement[]
  ) => Promise<readonly object[]>;
}

export const SWAG_VAULT_BINDING = "SwagVaultDatabase";

export const D1BindingSchema = Schema.declare<D1Binding>(
  (value): value is D1Binding =>
    Predicate.isObject(value) &&
    "prepare" in value &&
    Predicate.isFunction(value.prepare) &&
    "batch" in value &&
    Predicate.isFunction(value.batch)
);

export const swagVaultWriter = (database: D1Binding) =>
  contactVaultWriterOf({
    batch: (statements) =>
      Effect.tryPromise(() =>
        database.batch(
          statements.map((statement) =>
            database.prepare(statement.sql).bind(...statement.parameters)
          )
        )
      ).pipe(Effect.asVoid, Effect.orDie),
  });
