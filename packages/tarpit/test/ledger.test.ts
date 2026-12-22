import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import { sqlEventSink } from "../src/ledger-sql.ts";
import type { TarpitHit } from "../src/ports.ts";
import { DAY_MILLIS, START_DAY } from "./fixtures/host.ts";
import { openSqliteLedger } from "./fixtures/sqlite-ledger.ts";

const ALARM_AT = 5;

const hitOn = (day: number, id: string): typeof TarpitHit.Type => ({
  addressTrust: "trusted",
  at: day * DAY_MILLIS,
  day,
  decoy: "/.env",
  id,
  outcome: "decoy",
  planted: Option.some({ day, kind: "ops", nonce: 7 }),
  returned: [{ day: day - 1, kind: "relay", nonce: 8 }],
  stage: "decoys",
  visitor: Option.none(),
  visitorSalt: "random-daily",
});

const COUNTS =
  "select (select count(*) from tarpit_hit) as rows, (select coalesce(sum(hits), 0) from tarpit_day) as hits";

it.layer(NodeServices.layer)("SQL ledger", (test) => {
  test.effect(
    "two isolates on one ledger share the count and one alarm per day",
    () =>
      Effect.gen(function* sharedLedger() {
        const { query, sql } = yield* openSqliteLedger();
        const options = { alarmAt: ALARM_AT, onAlarm: () => Effect.void };

        const first = sqlEventSink(sql, options);
        const second = sqlEventSink(sql, options);

        for (const day of [START_DAY, START_DAY + 1]) {
          const settlements = yield* Effect.forEach(
            Array.from({ length: 10 }, (_, turn) => turn),
            (turn) =>
              (turn % 2 === 0 ? first : second).record(
                hitOn(day, `${day}-${turn}`)
              )
          );

          expect(settlements.map(({ hits }) => hits)).toEqual([
            1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
          ]);
          expect(settlements.filter(({ alarmWinner }) => alarmWinner)).toEqual([
            { alarmWinner: true, hits: ALARM_AT },
          ]);
        }

        expect(yield* query(COUNTS)).toEqual([{ hits: 20, rows: 20 }]);
        expect(
          yield* query(
            "select planted_kind, planted_nonce, returned from tarpit_hit limit 1"
          )
        ).toEqual([
          {
            planted_kind: "ops",
            planted_nonce: 7,
            returned: `[{"day":${START_DAY - 1},"kind":"relay","nonce":8}]`,
          },
        ]);
      })
  );

  test.effect("a failure anywhere in the batch records nothing", () =>
    Effect.gen(function* atomicBatch() {
      const { exec, query, sql } = yield* openSqliteLedger();

      const { record } = sqlEventSink(sql, {
        alarmAt: 1,
        onAlarm: () => Effect.void,
      });

      yield* exec(
        "create trigger planted_alarm_fault before update of alarmed_at on tarpit_day begin select raise(abort, 'planted'); end"
      );

      const refused = yield* record(hitOn(START_DAY, "a")).pipe(Effect.flip);
      expect(refused._tag).toBe("LedgerUnavailable");
      expect(yield* query(COUNTS)).toEqual([{ hits: 0, rows: 0 }]);

      yield* exec("drop trigger planted_alarm_fault");
      expect(yield* record(hitOn(START_DAY, "a"))).toEqual({
        alarmWinner: true,
        hits: 1,
      });
    })
  );
});
