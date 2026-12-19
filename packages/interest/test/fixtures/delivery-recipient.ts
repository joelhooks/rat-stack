import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Effect } from "effect";

import { durableDeliveryLedger } from "../../src/delivery-ledger-store.js";

export class DeliveryRecipient extends Cloudflare.DurableObject<DeliveryRecipient>()(
  "DeliveryRecipient",
  Cloudflare.DurableObjectState.pipe(
    Effect.map((state) =>
      Effect.gen(function* instance() {
        const runtime = yield* Effect.context<RuntimeContext>();
        const ledger = durableDeliveryLedger(state, runtime);

        const generation =
          ((yield* state.storage.get<number>("generation")) ?? 0) + 1;

        yield* state.storage.put("generation", generation);

        const count = state.storage
          .get<number>("effects")
          .pipe(Effect.map((value) => value ?? 0));

        const effect = Effect.gen(function* deliver() {
          const next = (yield* count) + 1;
          yield* state.storage.put("effects", next);

          return `result-${next}`;
        });

        return {
          apply: (key: string, attempt: number) =>
            ledger.applyOnce({ key, attempt, maxAttempts: 5, effect }),
          close: (
            key: string,
            attempts: number,
            remoteEffect: "unknown" | "not-applied"
          ) =>
            ledger.recordDeadLetter({
              key,
              attempts,
              remoteEffect,
              reason:
                remoteEffect === "unknown" ? "unconfirmed" : "attempt-limit",
            }),
          inspect: Effect.fnUntraced(function* inspect(key: string) {
            return {
              generation,
              effects: yield* count,
              state: yield* ledger.readState(key),
            };
          }),
          restart: () => state.abort("restart delivery recipient"),
        };
      })
    )
  )
) {}
