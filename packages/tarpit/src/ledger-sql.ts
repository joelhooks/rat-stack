import { Clock, Effect, Option, Schema } from "effect";

import { Canary } from "./canary.ts";
import { LedgerUnavailable } from "./ledger-unavailable.ts";
import { CanaryEventSink } from "./ports.ts";
import type { TarpitHit } from "./ports.ts";

export const RETENTION_DAYS = 30;

const DAY_MILLIS = 86_400_000;

export interface LedgerStatement {
  readonly parameters: readonly (number | string | null)[];
  readonly sql: string;
}

export type LedgerRow = Readonly<Record<string, Schema.Json>>;

export interface LedgerSql {
  readonly batch: (
    operation: LedgerUnavailable["operation"],
    statements: readonly LedgerStatement[]
  ) => Effect.Effect<readonly (readonly LedgerRow[])[], LedgerUnavailable>;
}

export interface LedgerOptions {
  readonly alarmAt: number;
  readonly onAlarm: (day: number, hits: number) => Effect.Effect<void>;
}

const RecordResult = Schema.Tuple([
  Schema.Array(Schema.Json),
  Schema.Tuple([Schema.Struct({ hits: Schema.Natural })]),
  Schema.Array(Schema.Struct({ day: Schema.Natural })),
]);

const decodeRecordResult = Schema.decodeUnknownEffect(RecordResult);

const encodeReturned = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(Canary))
);

const insertHit = (
  hit: typeof TarpitHit.Type,
  returned: string
): LedgerStatement => {
  const planted = Option.getOrNull(hit.planted);

  return {
    parameters: [
      hit.id,
      hit.day,
      hit.at,
      hit.decoy,
      hit.stage,
      hit.outcome,
      Option.getOrNull(hit.visitor),
      hit.visitorSalt,
      hit.addressTrust,
      planted?.kind ?? null,
      planted?.nonce ?? null,
      returned,
    ],
    sql: "insert into tarpit_hit (id, day, at, decoy, stage, outcome, visitor, visitor_salt, address_trust, planted_kind, planted_nonce, returned) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  };
};

const countHit = ({ day }: typeof TarpitHit.Type): LedgerStatement => ({
  parameters: [day],
  sql: "insert into tarpit_day (day, hits) values (?, 1) on conflict (day) do update set hits = hits + 1 returning hits",
});

const claimAlarm = ({ at, day }: typeof TarpitHit.Type, alarmAt: number) => ({
  parameters: [at, day, alarmAt],
  sql: "update tarpit_day set alarmed_at = ? where day = ? and hits >= ? and alarmed_at is null returning day",
});

export const sqlEventSink = (
  sql: LedgerSql,
  { alarmAt, onAlarm }: LedgerOptions
) =>
  CanaryEventSink.of({
    alarm: Effect.fn("CanaryEventSink.alarm")(function* alarm(day, hits) {
      yield* onAlarm(day, hits);
    }),
    record: Effect.fn("CanaryEventSink.record")(function* record(hit) {
      const returned = yield* encodeReturned(hit.returned).pipe(
        Effect.mapError(
          (cause) => new LedgerUnavailable({ cause, operation: "record" })
        )
      );

      const rows = yield* sql.batch("record", [
        insertHit(hit, returned),
        countHit(hit),
        claimAlarm(hit, alarmAt),
      ]);

      const [, [{ hits }], claimed] = yield* decodeRecordResult(rows).pipe(
        Effect.mapError(
          (cause) => new LedgerUnavailable({ cause, operation: "record" })
        )
      );

      return { alarmWinner: claimed.length === 1, hits };
    }),
  });

export const purgeLedger = Effect.fn("Tarpit.purgeLedger")(
  function* purgeLedger(sql: LedgerSql) {
    const cutoff =
      (yield* Clock.currentTimeMillis) - RETENTION_DAYS * DAY_MILLIS;

    yield* sql.batch("purge", [
      {
        parameters: [cutoff],
        sql: "delete from tarpit_hit where at < ?",
      },
      {
        parameters: [Math.floor(cutoff / DAY_MILLIS)],
        sql: "delete from tarpit_day where day < ?",
      },
    ]);
  }
);
