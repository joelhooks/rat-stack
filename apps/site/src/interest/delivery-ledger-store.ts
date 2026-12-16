import type * as Cloudflare from "@alchemy.run/cloudflare";
import {
  DeliveryDeadLetter,
  DeliveryState,
  DeliveryStorageError,
  makeDeliveryLedger,
} from "@rat-stack/core/delivery-ledger";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { DurableObjectStorageError } from "alchemy/Workers/Workerd/DurableObjectStorage";
import type { Context } from "effect";
import { Effect, Schema } from "effect";

const storageFailure = (operation: "read" | "write") => (cause: unknown) =>
  Effect.fail(new DeliveryStorageError({ operation, cause }));

const LegacyLetter = Schema.Struct({
  ...DeliveryDeadLetter.fields,
  remoteEffect: Schema.optionalKey(Schema.Never),
  alreadyApplied: Schema.Boolean,
});

const StoredRow = Schema.Struct({
  receipt: DeliveryState.fields.receipt,
  deadLetter: Schema.NullOr(Schema.Union([DeliveryDeadLetter, LegacyLetter])),
});

const decodeRow = Schema.decodeUnknownEffect(StoredRow);

const validateState = (key: string) =>
  Schema.decodeEffect(
    DeliveryState.check(
      Schema.makeFilter(
        ({ receipt, deadLetter }) =>
          (receipt === null || receipt.key === key) &&
          (deadLetter === null || deadLetter.key === key) &&
          (receipt !== null || deadLetter !== null)
      )
    )
  );

const restoreLetter = ({
  receipt,
  deadLetter,
}: typeof StoredRow.Type): typeof DeliveryState.Type => {
  if (deadLetter !== null && "alreadyApplied" in deadLetter) {
    const { alreadyApplied, ...letter } = deadLetter;

    return {
      receipt,
      deadLetter: {
        ...letter,
        remoteEffect: alreadyApplied ? "applied" : "unknown",
      },
    };
  }

  return { receipt, deadLetter };
};

export const durableDeliveryLedger = (
  state: Cloudflare.DurableObjectState["Service"],
  runtime: Context.Context<RuntimeContext>
) =>
  makeDeliveryLedger((key, run) =>
    state.storage
      .transaction((tx) =>
        Effect.gen(function* commit() {
          const row = `delivery-ledger:${key}`;

          const stored = yield* tx
            .get(row)
            .pipe(Effect.catchDefect(storageFailure("read")));

          const current =
            stored === undefined
              ? { receipt: null, deadLetter: null }
              : yield* decodeRow(stored).pipe(
                  Effect.map(restoreLetter),
                  Effect.flatMap(validateState(key)),
                  Effect.catch(storageFailure("read"))
                );

          const { result, write } = yield* run(current);

          if (write !== undefined) {
            yield* tx
              .put(row, write)
              .pipe(Effect.catchDefect(storageFailure("write")));
          }

          return result;
        })
      )
      .pipe(
        Effect.provideContext(runtime),
        Effect.mapError((cause) =>
          cause instanceof DurableObjectStorageError
            ? new DeliveryStorageError({ operation: "transaction", cause })
            : cause
        )
      )
  );
