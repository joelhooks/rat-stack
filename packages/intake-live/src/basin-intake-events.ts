import { IntakeEventsUnavailable } from "@rat-stack/core/intake";
import type {
  ContactRef,
  IntakeContact,
  IntakeStatement,
} from "@rat-stack/core/intake";
import { Context, DateTime, Effect, Schema } from "effect";

import { IntakeRowSchema, erasedRow, recordRows } from "./intake-rows.js";
import type { IntakeRow, IntakeRowSource } from "./intake-rows.js";

export interface UnstructuredIntakeRow {
  readonly value: typeof IntakeRowSchema.Encoded;
}

export interface IntakeRowSink {
  readonly send: (
    rows: readonly UnstructuredIntakeRow[]
  ) => Effect.Effect<void, IntakeEventsUnavailable>;
}

export class IntakeBackfill extends Context.Service<
  IntakeBackfill,
  {
    readonly record: (
      statements: readonly IntakeStatement[],
      contact?: IntakeContact
    ) => Effect.Effect<void, IntakeEventsUnavailable>;
  }
>()("@rat-stack/intake-live/basin-intake-events/IntakeBackfill") {}

const encodeRow = Schema.encodeEffect(IntakeRowSchema);

const stampFor = (source: IntakeRowSource) =>
  DateTime.now.pipe(
    Effect.map((now) => ({ recordedAt: DateTime.formatIso(now), source }))
  );

export const basinIntakeEvents = (sink: IntakeRowSink) => {
  const write = (rows: readonly IntakeRow[]) =>
    // oxlint-disable-next-line unicorn/no-array-method-this-argument -- Effect.forEach is the Effect combinator, not Array#forEach with a thisArg.
    Effect.forEach(rows, (row) =>
      encodeRow(row).pipe(Effect.map((value) => ({ value })))
    ).pipe(
      // oxlint-disable-next-line anti-slop-effect/require-cause-when-narrowing -- Intake row encoding errors can contain private contact fields and must not escape the adapter.
      Effect.mapError(() => new IntakeEventsUnavailable({})),
      Effect.flatMap((encoded) => sink.send(encoded))
    );

  const recordFrom =
    (source: IntakeRowSource) =>
    (statements: readonly IntakeStatement[], contact?: IntakeContact) =>
      stampFor(source).pipe(
        Effect.flatMap((stamp) => write(recordRows(statements, contact, stamp)))
      );

  return {
    backfill: { record: recordFrom("backfill") },
    events: {
      erase: (actor: ContactRef) =>
        stampFor("live").pipe(
          Effect.flatMap((stamp) => write([erasedRow(actor, stamp)]))
        ),
      record: recordFrom("live"),
    },
  } as const;
};
