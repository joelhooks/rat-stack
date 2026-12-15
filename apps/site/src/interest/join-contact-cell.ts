import {
  INDEX_ID_KEY,
  JOIN_CONTACT_RETENTION_MILLIS,
  JoinErasureSchema,
  readOutbox,
  commitPending,
  joinOutboxAlarm,
} from "@rat-stack/core/join-interest";
import type {
  ApplyPending,
  JoinCellStorage,
  JoinTransaction,
  JoinContact,
} from "@rat-stack/core/join-interest";
import { Clock, DateTime, Effect, Option, Schema } from "effect";

export const JOIN_CONTACT_KEY = "join-contact";

export const JOIN_ERASED_KEY = "join-erased";

const CONTACT_META_KEY = "join-contact-meta";

const ERASE_REQUEST_KEY = "join-erase-request";

const StoredContact = Schema.Struct({
  deliveryPending: Schema.optionalKey(Schema.Boolean),
  erase: Schema.Boolean,
  retentionDeadlineAt: Schema.optionalKey(Schema.Finite),
  sealed: Schema.String,
});

export interface JoinSnapshot {
  readonly sealed: string;
  readonly retentionDeadlineAt?: number;
  readonly initialized?: boolean;
  readonly seq?: number;
}

export interface JoinSaveOptions {
  readonly submissionId: string;
  readonly pending: JoinContact["pending"];
  readonly retentionDeadlineAt: number | undefined;
  readonly contactRef: string;
  readonly migration?:
    | undefined
    | {
        readonly snapshot: JoinSnapshot;
        readonly finished: boolean;
      };
}

const decodeLegacy = Schema.decodeUnknownOption(Schema.String);

const decodeStored = Schema.decodeUnknownOption(StoredContact);

const decodeMarker = Schema.decodeUnknownEffect(
  Schema.UndefinedOr(JoinErasureSchema)
);

const marker = (tx: JoinTransaction, key: string) =>
  tx.get(key).pipe(Effect.flatMap(decodeMarker), Effect.orDie);

const current = Effect.fnUntraced(function* current(
  tx: JoinTransaction
): Effect.fn.Return<typeof StoredContact.Type | undefined> {
  const value = yield* tx.get(JOIN_CONTACT_KEY);

  if (value === undefined) {
    return yield* Effect.undefined;
  }

  return Option.getOrElse(decodeStored(value), () => ({
    erase: false,
    sealed: Option.getOrElse(decodeLegacy(value), () => ""),
  }));
});

const project = Effect.fnUntraced(function* project(
  tx: JoinTransaction,
  id: string
) {
  const contact = yield* current(tx);
  const eraseRequest = yield* marker(tx, ERASE_REQUEST_KEY);

  const wanted =
    eraseRequest !== undefined ||
    (contact !== undefined &&
      (contact.erase || contact.deliveryPending === true));

  yield* commitPending(tx, id, wanted, contact?.retentionDeadlineAt);
});

const remove = Effect.fnUntraced(function* remove(
  tx: JoinTransaction,
  id: string | undefined
) {
  yield* tx.put(JOIN_ERASED_KEY, true);
  yield* tx.delete(JOIN_CONTACT_KEY);

  if (id !== undefined) {
    yield* project(tx, id);
  }
});

const readLive = Effect.fnUntraced(function* readLive(tx: JoinTransaction) {
  const contact = yield* current(tx);

  if (
    contact?.retentionDeadlineAt !== undefined &&
    (yield* Clock.currentTimeMillis) >= contact.retentionDeadlineAt
  ) {
    const id = yield* tx.get(INDEX_ID_KEY);
    yield* remove(tx, Option.getOrUndefined(decodeLegacy(id)));
    yield* Effect.logWarning("join contact erased at retention deadline");

    return yield* Effect.undefined;
  }

  return contact;
});

const matchesSnapshot = Effect.fnUntraced(function* matchesSnapshot(
  tx: JoinTransaction,
  held: typeof StoredContact.Type | undefined,
  snapshot: JoinSnapshot
) {
  const row = yield* readOutbox(tx);

  return (
    held?.sealed === snapshot.sealed &&
    held.retentionDeadlineAt === snapshot.retentionDeadlineAt &&
    (snapshot.seq ?? 0) === (row?.seq ?? 0)
  );
});

const saveMetadata = Effect.fnUntraced(function* saveMetadata(
  tx: JoinTransaction,
  options: JoinSaveOptions
) {
  const { contactRef, migration } = options;
  const erase = options.pending === "erase";
  const prior = yield* marker(tx, CONTACT_META_KEY);

  const legacy =
    migration !== undefined &&
    migration.snapshot.retentionDeadlineAt === undefined;

  const metadata = yield* Schema.decodeEffect(JoinErasureSchema)({
    contactRef: prior?.contactRef ?? contactRef,
    handedToDrovr: legacy || prior?.handedToDrovr === true,
    handedToDrovrAt: prior?.handedToDrovrAt ?? null,
    pending: "erase",
  }).pipe(Effect.orDie);

  if (prior === undefined || legacy) {
    yield* tx.put(CONTACT_META_KEY, metadata);
  }

  if (erase) {
    yield* tx.put(ERASE_REQUEST_KEY, metadata);
  }
});

export const joinContactCell = (
  storage: JoinCellStorage,
  apply: ApplyPending
) => {
  const joinErase = (id: string) => storage.transaction((tx) => remove(tx, id));

  const joinReadSnapshot = () =>
    storage.transaction((tx) =>
      Effect.gen(function* snapshot() {
        const contact = yield* readLive(tx);

        if (contact === undefined) {
          return yield* Effect.undefined;
        }

        const { sealed, retentionDeadlineAt } = contact;

        const row = yield* readOutbox(tx);

        const initialized =
          row !== undefined && contact.deliveryPending !== undefined;

        const seq = row?.seq ?? 0;

        return retentionDeadlineAt === undefined
          ? { sealed, initialized, seq }
          : { sealed, retentionDeadlineAt, initialized, seq };
      })
    );

  return {
    alarm: joinOutboxAlarm(
      storage,
      (tx) =>
        readLive(tx).pipe(
          Effect.map((contact) => contact?.retentionDeadlineAt)
        ),
      apply
    ),
    joinErase,
    joinReadSnapshot,
    joinRead: () =>
      joinReadSnapshot().pipe(Effect.map((snapshot) => snapshot?.sealed)),
    joinReadRetentionDeadline: () =>
      storage.transaction((tx) =>
        current(tx).pipe(Effect.map((contact) => contact?.retentionDeadlineAt))
      ),
    joinReadErasure: () =>
      storage.transaction((tx) => marker(tx, ERASE_REQUEST_KEY)),
    joinReadHandoff: () =>
      storage.transaction((tx) => marker(tx, CONTACT_META_KEY)),
    joinInitializeGone: (id: string) =>
      storage.transaction((tx) =>
        Effect.gen(function* initializeGone() {
          if (
            (yield* current(tx)) === undefined &&
            (yield* readOutbox(tx)) === undefined
          ) {
            yield* project(tx, id);
          }
        })
      ),
    joinRequestErase: Effect.fn("JoinContactCell.joinRequestErase")(
      function* joinRequestErase(id: string) {
        const request = yield* storage.transaction((tx) =>
          Effect.gen(function* recordRequest() {
            const metadata = yield* marker(tx, CONTACT_META_KEY);

            if (metadata !== undefined) {
              yield* tx.put(ERASE_REQUEST_KEY, metadata);
            }

            yield* tx.put(JOIN_ERASED_KEY, true);
            yield* project(tx, id);

            return metadata;
          })
        );

        yield* joinErase(id);

        return request;
      }
    ),
    joinCompleteErasure: (id: string) =>
      storage.transaction((tx) =>
        Effect.gen(function* complete() {
          yield* tx.delete(ERASE_REQUEST_KEY);
          yield* project(tx, id);
        })
      ),
    joinMarkHandedToDrovr: (legacy?: boolean) =>
      storage.transaction((tx) =>
        Effect.gen(function* handoff() {
          const metadata = yield* marker(tx, CONTACT_META_KEY);

          if (metadata === undefined) {
            return yield* Effect.die(
              new Error(
                "Join contact handoff metadata is missing. Erasure forwarding needs a durable contact reference. Fix: call `joinRetentionBackfill` before retrying delivery."
              )
            );
          }

          const handedToDrovrAt =
            legacy === true || metadata.handedToDrovr
              ? metadata.handedToDrovrAt
              : DateTime.formatIso(yield* DateTime.now);

          const handed = { ...metadata, handedToDrovr: true, handedToDrovrAt };
          yield* tx.put(CONTACT_META_KEY, handed);

          if ((yield* marker(tx, ERASE_REQUEST_KEY)) !== undefined) {
            yield* tx.put(ERASE_REQUEST_KEY, handed);
          }

          return yield* Effect.void;
        })
      ),
    joinSave: Effect.fn("JoinContactCell.joinSave")(function* joinSave(
      sealed: string,
      options: JoinSaveOptions
    ) {
      const { submissionId, pending, migration } = options;
      const erase = pending === "erase";

      const deletePayload = yield* storage.transaction((tx) =>
        Effect.gen(function* save() {
          const held = yield* current(tx);

          if (
            migration !== undefined &&
            !(yield* matchesSnapshot(tx, held, migration.snapshot))
          ) {
            return false;
          }

          if (held?.erase === true && !erase) {
            return false;
          }

          const erased = (yield* tx.get(JOIN_ERASED_KEY)) === true;

          if (erased && !erase) {
            return false;
          }

          yield* saveMetadata(tx, options);
          const now = yield* Clock.currentTimeMillis;

          const retentionDeadlineAt = Math.min(
            now + JOIN_CONTACT_RETENTION_MILLIS,
            held?.retentionDeadlineAt ?? Infinity,
            options.retentionDeadlineAt ?? Infinity
          );

          if (!erased && now >= retentionDeadlineAt) {
            yield* remove(tx, submissionId);

            return false;
          }

          if (!erased) {
            const contact = yield* Schema.decodeEffect(StoredContact)({
              sealed,
              erase,
              deliveryPending: pending === "delivery",
              retentionDeadlineAt,
            }).pipe(Effect.orDie);

            yield* tx.put(JOIN_CONTACT_KEY, contact);
          }

          const retiring =
            migration !== undefined && (migration.finished || erase);

          if (retiring) {
            yield* tx.put(JOIN_ERASED_KEY, true);
          }

          yield* project(tx, submissionId);

          return retiring;
        })
      );

      if (deletePayload) {
        yield* joinErase(submissionId);
      }
    }),
  };
};
