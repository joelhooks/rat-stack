import { expect, it } from "@effect/vitest";
import { Clock, Effect, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { HelpFileOutcome } from "../src/workshop-help/store.js";
import { sqliteHelpDesk } from "./fixtures/help-desk-sqlite.js";

const retentionMillis = 3000;

const Step = Schema.TaggedUnion({
  File: {},
  Wait: {
    millis: Schema.Int.check(Schema.isBetween({ maximum: 4000, minimum: 1 })),
  },
});

const reportNamed = (reportId: string) => ({
  emailHash: "a".repeat(64),
  errorText: null,
  matched: 0,
  os: null,
  redacted: false,
  reportId,
  step: 3,
  symptom: "stuck",
  test: false,
});

it.effect.prop(
  "each alarm deletes exactly the reports whose retention ended and re-arms for the oldest one left",
  {
    steps: Arbitrary.array(Arbitrary.schema(Step), {
      maxLength: 20,
      minLength: 1,
    }),
  },
  ({ steps }) =>
    Effect.gen(function* checkExpiry() {
      const { advance, alarmAt, desk, storedIds } = yield* sqliteHelpDesk({
        perAttendeePerDay: 100,
        retentionMillis,
        total: 100,
      });

      const filedAt = new Map<string, number>();

      for (const [index, step] of steps.entries()) {
        yield* Step.match(step, {
          File: Effect.fnUntraced(function* fileReport() {
            const id = `report-${String(index).padStart(2, "0")}`;
            const outcome = yield* desk.file(reportNamed(id));
            expect(HelpFileOutcome.guards.Filed(outcome)).toBe(true);
            filedAt.set(id, yield* Clock.currentTimeMillis);
          }),
          Wait: ({ millis }) => advance(millis),
        });

        const now = yield* Clock.currentTimeMillis;

        const live = [...filedAt].filter(
          ([, at]) => now < at + retentionMillis
        );

        const [oldest] = live;

        expect(yield* storedIds).toStrictEqual(live.map(([id]) => id));
        expect(yield* alarmAt).toBe(
          oldest === undefined ? null : oldest[1] + retentionMillis
        );
      }
    }).pipe(Effect.scoped)
);
