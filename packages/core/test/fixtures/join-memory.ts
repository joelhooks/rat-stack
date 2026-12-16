import { Effect, Semaphore } from "effect";

import { applyPendingRevision } from "../../src/join-intake-outbox.js";
import type {
  JoinCellStorage,
  ApplyPending,
  JoinTransaction,
} from "../../src/join-intake-outbox.js";

export const memoryStorage = (
  entries = new Map<string, unknown>(),
  options: {
    readonly rejectDelete?: (key: string) => boolean;
    readonly read?: (key: string) => void;
    readonly write?: (key: string) => void;
  } = {}
) => {
  const lock = Semaphore.makeUnsafe(1);
  let alarm: number | undefined;

  const transaction: JoinCellStorage["transaction"] = Effect.fnUntraced(
    function* transaction<A>(body: (tx: JoinTransaction) => Effect.Effect<A>) {
      const staged = new Map(entries);
      let next = alarm;

      const result = yield* body({
        get: (key) =>
          Effect.sync(() => {
            options.read?.(key);

            return staged.get(key);
          }),
        put: (key, value) =>
          Effect.sync(() => {
            options.write?.(key);
            staged.set(key, value);
          }),
        delete: (key) =>
          Effect.suspend(() =>
            options.rejectDelete?.(key) === true
              ? Effect.die("payload unavailable")
              : Effect.sync(() => staged.delete(key))
          ),
        setAlarm: (at) =>
          Effect.sync(() => {
            next = at;
          }),
        deleteAlarm: () =>
          Effect.sync(() => {
            next = undefined;
          }),
      });

      entries.clear();

      for (const [key, value] of staged) {
        entries.set(key, value);
      }

      alarm = next;

      return result;
    },
    lock.withPermits(1)
  );

  return {
    transaction,
    entries,
    get alarm() {
      return alarm;
    },
  };
};

export const memoryIndex = () => {
  const storage = memoryStorage();

  const apply: ApplyPending = (id, seq, wanted) =>
    storage.transaction((tx) => applyPendingRevision(tx, id, seq, wanted));

  return {
    apply,
    ids: () =>
      [...storage.entries.keys()].flatMap((key) =>
        key.startsWith("pending:") ? [key.slice("pending:".length)] : []
      ),
  };
};
