import * as Cloudflare from "@alchemy.run/cloudflare";
import { OUTBOX_KEY } from "@rat-stack/core/join-interest";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Deferred, Effect, Fiber } from "effect";

import { nativeJoinStorage } from "../../src/interest/interest-durable-object.js";
import InterestIndex from "../../src/interest/interest-index-durable-object.js";
import { joinContactCell } from "../../src/interest/join-contact-cell.js";

export const options = (id: string, deadline?: number) => ({
  submissionId: id,
  contactRef: id,
  pending: "delivery" as const,
  retentionDeadlineAt: deadline,
});

export class AckBarrier extends Cloudflare.DurableObject<AckBarrier>()(
  "AckBarrier",
  Effect.all({
    state: Cloudflare.DurableObjectState,
    index: InterestIndex,
  }).pipe(
    Effect.map(({ state, index }) =>
      Effect.gen(function* instance() {
        const storage = nativeJoinStorage(
          state,
          yield* Effect.context<RuntimeContext>()
        );

        const applied = yield* Deferred.make<boolean>();
        const release = yield* Deferred.make<boolean>();

        const cell = joinContactCell(
          storage,
          Effect.fnUntraced(function* apply(id, seq, wanted) {
            yield* index.getByName("index").applyPending(id, seq, wanted);
            yield* Deferred.succeed(applied, true);
            yield* Deferred.await(release);
          })
        );

        return {
          alarm: cell.alarm,
          exercise: Effect.fnUntraced(function* exercise(id: string) {
            yield* cell.joinSave("first", options(id));
            const inflight = yield* Effect.forkChild(cell.alarm());
            yield* Deferred.await(applied);
            yield* cell.joinSave("second", {
              ...options(id),
              pending: undefined,
            });
            yield* Deferred.succeed(release, true);
            yield* Fiber.join(inflight);

            return yield* storage.transaction((tx) => tx.get(OUTBOX_KEY));
          }),
        };
      })
    )
  )
) {}
