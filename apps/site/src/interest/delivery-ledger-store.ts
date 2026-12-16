import type * as Cloudflare from "@alchemy.run/cloudflare";
import {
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

const storedState = (key: string) =>
  Schema.decodeUnknownEffect(
    DeliveryState.check(
      Schema.makeFilter(
        ({ receipt, deadLetter }) =>
          (receipt === null || receipt.key === key) &&
          (deadLetter === null || deadLetter.key === key) &&
          (receipt !== null || deadLetter !== null)
      )
    )
  );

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
              : yield* storedState(key)(stored).pipe(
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
