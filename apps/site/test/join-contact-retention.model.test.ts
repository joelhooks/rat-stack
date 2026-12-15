import { expect, it } from "@effect/vitest";
import {
  JOIN_CONTACT_RETENTION_MILLIS,
  JoinOutbox,
} from "@rat-stack/core/join-interest";
import { Clock, DateTime, Effect, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";
import { TestClock } from "effect/testing";

import { memoryStorage } from "../../../packages/core/test/fixtures/join-memory.js";
import {
  JOIN_CONTACT_KEY,
  joinContactCell,
} from "../src/interest/join-contact-cell.js";

const Command = Schema.Struct({
  advance: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 86_401 })),
  kind: Schema.Literals([
    "save",
    "erase",
    "requestErase",
    "accepted",
    "tombstone",
    "restart",
    "alarm",
  ]),
});

it.effect.prop(
  "a durable deadline survives saves and restarts; alarms erase sealed data and late saves cannot restore it",
  {
    commands: Arbitrary.array(Arbitrary.schema(Command), {
      minLength: 1,
      maxLength: 15,
    }),
  },
  ({ commands }) =>
    Effect.gen(function* retentionHistory() {
      const storage = memoryStorage();
      const { entries } = storage;
      const id = "synthetic-retention";

      const options = {
        submissionId: id,
        contactRef: "synthetic-retention-contact",
        pending: undefined,
        retentionDeadlineAt: undefined,
      };

      let cell = joinContactCell(storage, () => Effect.void);

      const deadline =
        (yield* Clock.currentTimeMillis) + JOIN_CONTACT_RETENTION_MILLIS;

      let erased = false;
      let marker = false;
      let handedToDrovr = false;
      let handedToDrovrAt: string | null = null;
      let sealed = "first-sealed-contact";
      yield* cell.joinSave(sealed, {
        ...options,
        retentionDeadlineAt: deadline,
      });

      for (const [index, command] of commands.entries()) {
        yield* TestClock.adjust(command.advance * 1000);
        const now = yield* Clock.currentTimeMillis;
        const alarmAt = storage.alarm;

        if (alarmAt !== undefined && alarmAt <= now) {
          yield* cell.alarm();
          erased ||= now >= deadline;
        }

        if (command.kind === "restart") {
          cell = joinContactCell(storage, () => Effect.void);
        } else if (command.kind === "erase" || command.kind === "accepted") {
          if (command.kind === "accepted") {
            if (!handedToDrovr) {
              handedToDrovrAt = DateTime.formatIso(yield* DateTime.now);
            }

            yield* cell.joinMarkHandedToDrovr();
            handedToDrovr = true;
          }

          yield* cell.joinErase(id);
          erased = true;
        } else if (command.kind === "requestErase") {
          yield* cell.joinRequestErase(id);
          yield* cell.joinErase(id);
          marker = true;
          erased = true;
        } else if (command.kind === "tombstone") {
          yield* cell.joinCompleteErasure(id);
          marker = false;
        } else if (command.kind === "alarm") {
          yield* cell.alarm();
        } else {
          sealed = `sealed-contact-${index}`;
          yield* cell.joinSave(sealed, {
            ...options,
            retentionDeadlineAt: now + JOIN_CONTACT_RETENTION_MILLIS,
          });
        }

        expect(yield* cell.joinRead()).toBe(erased ? undefined : sealed);
        expect(yield* cell.joinReadErasure()).toEqual(
          marker
            ? {
                contactRef: "synthetic-retention-contact",
                handedToDrovr,
                handedToDrovrAt,
                pending: "erase",
              }
            : undefined
        );

        const row = yield* Schema.decodeUnknownEffect(JoinOutbox)(
          entries.get("join-index-outbox")
        );

        if (row.seq > row.ackedSeq) {
          expect(storage.alarm).toBeGreaterThan(now);

          if (!erased) {
            expect(storage.alarm).toBeLessThanOrEqual(deadline);
          }
        } else {
          expect(storage.alarm).toBe(erased ? undefined : deadline);
        }

        if (erased) {
          expect(entries.has(JOIN_CONTACT_KEY)).toBe(false);
        }
      }

      const now = yield* Clock.currentTimeMillis;
      yield* TestClock.adjust(Math.max(0, deadline - now));
      yield* cell.alarm();

      expect(entries.has(JOIN_CONTACT_KEY)).toBe(false);
      yield* cell.joinSave("late-result", options);
      expect(yield* cell.joinRead()).toBeUndefined();
      expect((yield* cell.joinReadErasure()) !== undefined).toBe(marker);
    }),
  { arbitrary: { runs: 200 } }
);
