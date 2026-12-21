import { Context, Effect, Layer, SynchronizedRef } from "effect";

import type { AdmissionStorageError } from "./errors/index.js";
import type { RoutingReceipt } from "./schema.js";

export interface ReceiptSinkService {
  readonly record: (
    receipt: RoutingReceipt
  ) => Effect.Effect<void, AdmissionStorageError>;
}

export class ReceiptSink extends Context.Service<
  ReceiptSink,
  ReceiptSinkService
>()("@rat-stack/judge-router/receipt-sink/ReceiptSink") {
  static readonly noop: Layer.Layer<ReceiptSink> = Layer.succeed(
    ReceiptSink,
    ReceiptSink.of({
      record: Effect.fn("ReceiptSink.record")(function* record(
        _receipt: RoutingReceipt
      ) {
        yield* Effect.void;
      }),
    })
  );
}

export const makeMemoryReceiptSink = Effect.fnUntraced(
  function* makeMemoryReceiptSink() {
    const ref = yield* SynchronizedRef.make<readonly RoutingReceipt[]>([]);

    const service = ReceiptSink.of({
      record: Effect.fn("ReceiptSink.record")(function* record(
        receipt: RoutingReceipt
      ) {
        yield* SynchronizedRef.update(ref, (items) => [...items, receipt]);
      }),
    });

    const readAll = SynchronizedRef.get(ref);

    return { layer: Layer.succeed(ReceiptSink, service), readAll, service };
  }
);
