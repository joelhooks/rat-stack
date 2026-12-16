import {
  Clock,
  Context,
  Effect,
  HashMap,
  Layer,
  Option,
  Schema,
  SynchronizedRef,
} from "effect";

import type { DeliveryStorageError } from "./delivery-storage-error.js";

export { DeliveryStorageError } from "./delivery-storage-error.js";

export const DeliveryKey = Schema.NonEmptyString;

const Attempt = Schema.Int.check(Schema.isGreaterThan(0));

const DeliveryAttempt = Schema.Struct({
  key: DeliveryKey,
  attempt: Attempt,
  maxAttempts: Attempt,
});

export const DeliveryReceipt = Schema.Struct({
  key: DeliveryKey,
  appliedAt: Schema.Int,
  attempt: Attempt,
  resultRef: Schema.NonEmptyString,
});

const Exhaustion = Schema.Struct({
  key: DeliveryKey,
  attempts: Attempt,
  reason: Schema.NonEmptyString,
  remoteEffect: Schema.optionalKey(Schema.Literals(["unknown", "not-applied"])),
});

export const DeliveryDeadLetter = Schema.Struct({
  ...Exhaustion.fields,
  deadLetteredAt: Schema.Int,
  remoteEffect: Schema.Literals(["applied", "not-applied", "unknown"]),
});

export const DeliveryOutcome = Schema.TaggedUnion({
  Applied: { receipt: DeliveryReceipt },
  Replayed: { receipt: DeliveryReceipt },
  DeadLettered: { deadLetter: DeliveryDeadLetter },
});

export const DeliveryState = Schema.Struct({
  receipt: Schema.NullOr(DeliveryReceipt),
  deadLetter: Schema.NullOr(DeliveryDeadLetter),
}).check(
  Schema.makeFilter(
    ({ receipt, deadLetter }) =>
      deadLetter === null ||
      (deadLetter.remoteEffect === "applied") === (receipt !== null)
  )
);

type LedgerError = Schema.SchemaError | DeliveryStorageError;

type ApplyOnce<E, R> = typeof DeliveryAttempt.Type & {
  readonly effect: Effect.Effect<string, E, R>;
};

export class DeliveryLedger extends Context.Service<
  DeliveryLedger,
  {
    readonly applyOnce: <E, R>(
      input: ApplyOnce<E, R>
    ) => Effect.Effect<typeof DeliveryOutcome.Type, LedgerError | E, R>;
    readonly recordDeadLetter: (
      input: typeof Exhaustion.Type
    ) => Effect.Effect<typeof DeliveryDeadLetter.Type, LedgerError>;
    readonly readState: (
      key: typeof DeliveryKey.Type
    ) => Effect.Effect<typeof DeliveryState.Type, LedgerError>;
  }
>()("@rat-stack/core/delivery-ledger/DeliveryLedger") {}

interface Change<A> {
  readonly result: A;
  readonly write?: typeof DeliveryState.Type;
}

export type DeliveryTransaction = <A, E, R>(
  key: typeof DeliveryKey.Type,
  run: (state: typeof DeliveryState.Type) => Effect.Effect<Change<A>, E, R>
) => Effect.Effect<A, E | DeliveryStorageError, R>;

const close = Effect.fnUntraced(function* close(
  state: typeof DeliveryState.Type,
  input: typeof Exhaustion.Type
): Effect.fn.Return<
  Change<typeof DeliveryDeadLetter.Type>,
  Schema.SchemaError
> {
  if (state.deadLetter !== null) {
    return { result: state.deadLetter };
  }

  const deadLetter = yield* Schema.decodeEffect(DeliveryDeadLetter)({
    ...input,
    remoteEffect:
      state.receipt === null ? (input.remoteEffect ?? "unknown") : "applied",
    deadLetteredAt: yield* Clock.currentTimeMillis,
  });

  return { result: deadLetter, write: { ...state, deadLetter } };
});

export const makeDeliveryLedger = (transaction: DeliveryTransaction) =>
  DeliveryLedger.of({
    applyOnce: Effect.fn("DeliveryLedger.applyOnce")(function* applyOnce<E, R>(
      input: ApplyOnce<E, R>
    ) {
      const { key, attempt, maxAttempts } =
        yield* Schema.decodeEffect(DeliveryAttempt)(input);

      return yield* transaction(
        key,
        Effect.fnUntraced(function* apply(state): Effect.fn.Return<
          Change<typeof DeliveryOutcome.Type>,
          E | LedgerError,
          R
        > {
          if (state.deadLetter !== null) {
            return {
              result: DeliveryOutcome.cases.DeadLettered.make({
                deadLetter: state.deadLetter,
              }),
            };
          }

          if (state.receipt !== null) {
            return {
              result: DeliveryOutcome.cases.Replayed.make({
                receipt: state.receipt,
              }),
            };
          }

          if (attempt > maxAttempts) {
            const change = yield* close(state, {
              key,
              attempts: maxAttempts,
              reason: "attempt-limit",
              remoteEffect: "not-applied",
            });

            return {
              ...change,
              result: DeliveryOutcome.cases.DeadLettered.make({
                deadLetter: change.result,
              }),
            };
          }

          const resultRef = yield* input.effect;

          const receipt = yield* Schema.decodeEffect(DeliveryReceipt)({
            key,
            attempt,
            resultRef,
            appliedAt: yield* Clock.currentTimeMillis,
          });

          return {
            result: DeliveryOutcome.cases.Applied.make({ receipt }),
            write: { ...state, receipt },
          };
        })
      );
    }),
    recordDeadLetter: Effect.fn("DeliveryLedger.recordDeadLetter")(
      function* recordDeadLetter(input) {
        const exhaustion = yield* Schema.decodeEffect(Exhaustion)(input);

        return yield* transaction(exhaustion.key, (state) =>
          close(state, exhaustion)
        );
      }
    ),
    readState: Effect.fn("DeliveryLedger.readState")(
      function* readState(input) {
        const key = yield* Schema.decodeEffect(DeliveryKey)(input);

        return yield* transaction(key, (result) => Effect.succeed({ result }));
      }
    ),
  });

export const makeMemoryDeliveryLedger = Effect.fnUntraced(
  function* makeMemoryDeliveryLedger() {
    const rows = yield* SynchronizedRef.make(
      HashMap.empty<typeof DeliveryKey.Type, typeof DeliveryState.Type>()
    );

    return makeDeliveryLedger((key, run) =>
      SynchronizedRef.modifyEffect(rows, (current) =>
        run(
          Option.getOrElse(HashMap.get(current, key), () => ({
            receipt: null,
            deadLetter: null,
          }))
        ).pipe(
          Effect.map(
            ({ result, write }) =>
              [
                result,
                write === undefined
                  ? current
                  : HashMap.set(current, key, write),
              ] as const
          )
        )
      )
    );
  }
);

export const memoryDeliveryLedgerLayer = Layer.effect(
  DeliveryLedger,
  makeMemoryDeliveryLedger()
);
