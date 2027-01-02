import type { StoredEvent } from "@alchemy.run/domain/Platform";
import { Effect, Semaphore } from "effect";

import type { Receipt, Snapshot, Storage } from "./ports.ts";

export const memoryStorage = Effect.fn("BroadcastDrafts.memory")(
  function* memoryStorage(
    now: Effect.Effect<number>
  ): Effect.fn.Return<Storage> {
    const gates = yield* Effect.sync(
      () => new Map<string, Semaphore.Semaphore>()
    );

    const locked = (id: string) => {
      const gate = gates.get(id) ?? Semaphore.makeUnsafe(1);
      gates.set(id, gate);

      return gate.withPermits(1);
    };

    const snapshots = new Map<string, Snapshot>();
    const receipts = new Map<string, Receipt>();
    const history = new Map<string, StoredEvent[]>();
    const pending = new Map<string, { id: string; event: StoredEvent }>();

    const read = (id: string) =>
      structuredClone(snapshots.get(id) ?? { state: null, version: 0 });

    const transact: Storage["transact"] = Effect.fn(
      "BroadcastDrafts.memory.transact"
    )(
      function* transact(id, commandId, decide) {
        const key = JSON.stringify([id, commandId]);

        const commit = yield* decide(
          read(id),
          structuredClone(receipts.get(key))
        );

        if (!("result" in commit)) {
          return commit;
        }

        const { state, version, fingerprint, result, events } =
          structuredClone(commit);

        receipts.set(key, { fingerprint, result });

        if (events.length) {
          snapshots.set(id, { state, version });
          history.set(id, [...(history.get(id) ?? []), ...events]);

          for (const event of events) {
            pending.set(JSON.stringify([id, event.envelope.seq]), {
              id,
              event,
            });
          }
        }

        return commit.result;
      },
      (effect, id) => locked(id)(effect)
    );

    return {
      now,
      transact,
      read: (id) => Effect.sync(() => read(id)),
      ids: Effect.sync(() => [...snapshots.keys()]),
      history: (id) =>
        Effect.sync(() => structuredClone(history.get(id) ?? [])),
      pending: Effect.sync(() => structuredClone([...pending.values()])),
      acknowledge: (id, seq) =>
        Effect.sync(() => {
          pending.delete(JSON.stringify([id, seq]));
        }),
    };
  }
);
