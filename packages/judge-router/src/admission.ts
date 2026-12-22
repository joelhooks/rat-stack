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

import { AdmissionStorageError } from "./errors/index.js";
import type {
  AdmissionClaimResult,
  AdmissionKey,
  AdmissionRecord,
  LaneAverageAudit,
  PassStats,
} from "./schema.js";
import {
  AdmissionClaimResultSchema,
  AdmissionKeySchema,
  AdmissionRecordSchema,
  NonNegativeIntSchema,
  admissionKeyString,
} from "./schema.js";

const decodeAdmissionKey = Schema.decodeEffect(AdmissionKeySchema);

const decodeMaxPairs = Schema.decodeEffect(NonNegativeIntSchema);

export interface ClaimAdmissionInput {
  readonly key: AdmissionKey;
  readonly maxPairsPerPass: number;
  readonly passId: string;
}

export interface CompleteAdmissionInput {
  readonly key: AdmissionKey;
  readonly outcome: LaneAverageAudit;
  readonly requestIds: readonly string[];
}

export interface FailAdmissionInput {
  readonly failureTag: string;
  readonly key: AdmissionKey;
  readonly requestIds: readonly string[];
}

export interface AdmissionLedgerService {
  readonly claim: (
    input: ClaimAdmissionInput
  ) => Effect.Effect<AdmissionClaimResult, AdmissionStorageError>;
  readonly complete: (
    input: CompleteAdmissionInput
  ) => Effect.Effect<AdmissionRecord, AdmissionStorageError>;
  readonly fail: (
    input: FailAdmissionInput
  ) => Effect.Effect<AdmissionRecord, AdmissionStorageError>;
  readonly passStats: (
    passId: string
  ) => Effect.Effect<PassStats, AdmissionStorageError>;
  readonly read: (
    key: AdmissionKey
  ) => Effect.Effect<Option.Option<AdmissionRecord>, AdmissionStorageError>;
}

export class AdmissionLedger extends Context.Service<
  AdmissionLedger,
  AdmissionLedgerService
>()("@rat-stack/judge-router/admission/AdmissionLedger") {}

export interface AdmissionSnapshot {
  readonly passClaimed: number;
  readonly passDeferred: number;
  readonly record: Option.Option<AdmissionRecord>;
}

export interface AdmissionWrite<A> {
  readonly nextPassClaimed?: number;
  readonly nextPassDeferred?: number;
  readonly nextRecord?: AdmissionRecord;
  readonly result: A;
}

export const applyClaimTransition = (
  snapshot: AdmissionSnapshot,
  key: AdmissionKey,
  maxPairsPerPass: number,
  now: number
): AdmissionWrite<AdmissionClaimResult> => {
  if (Option.isSome(snapshot.record)) {
    const existing = snapshot.record.value;

    if (existing.status === "completed") {
      return {
        result: AdmissionClaimResultSchema.cases.AlreadyCompleted.make({
          record: existing,
        }),
      };
    }

    if (existing.status === "failed") {
      return {
        result: AdmissionClaimResultSchema.cases.AlreadyFailed.make({
          record: existing,
        }),
      };
    }

    return {
      result: AdmissionClaimResultSchema.cases.AlreadyPending.make({
        record: existing,
      }),
    };
  }

  if (snapshot.passClaimed >= maxPairsPerPass) {
    const nextPassDeferred = snapshot.passDeferred + 1;

    return {
      nextPassDeferred,
      result: AdmissionClaimResultSchema.cases.Deferred.make({
        claimedInPass: snapshot.passClaimed,
        deferredInPass: nextPassDeferred,
        maxPairsPerPass,
      }),
    };
  }

  const record: AdmissionRecord = {
    claimedAt: now,
    failureTag: null,
    key,
    outcome: null,
    requestIds: [],
    status: "pending",
    updatedAt: now,
  };

  return {
    nextPassClaimed: snapshot.passClaimed + 1,
    nextRecord: record,
    result: AdmissionClaimResultSchema.cases.Claimed.make({ record }),
  };
};

export const applyCompleteTransition = (
  snapshot: AdmissionSnapshot,
  outcome: LaneAverageAudit,
  requestIds: readonly string[],
  now: number
): AdmissionWrite<AdmissionRecord> | null => {
  if (Option.isNone(snapshot.record)) {
    return null;
  }

  const current = snapshot.record.value;

  if (current.status !== "pending") {
    return { result: current };
  }

  const updated: AdmissionRecord = {
    claimedAt: current.claimedAt,
    failureTag: null,
    key: current.key,
    outcome,
    requestIds: [...requestIds],
    status: "completed",
    updatedAt: now,
  };

  return { nextRecord: updated, result: updated };
};

export const applyFailTransition = (
  snapshot: AdmissionSnapshot,
  failureTag: string,
  requestIds: readonly string[],
  now: number
): AdmissionWrite<AdmissionRecord> | null => {
  if (Option.isNone(snapshot.record)) {
    return null;
  }

  const current = snapshot.record.value;

  if (current.status !== "pending") {
    return { result: current };
  }

  const updated: AdmissionRecord = {
    claimedAt: current.claimedAt,
    failureTag,
    key: current.key,
    outcome: null,
    requestIds: [...requestIds],
    status: "failed",
    updatedAt: now,
  };

  return { nextRecord: updated, result: updated };
};

export type AdmissionTransaction = <A>(
  identity: string,
  passId: string | null,
  run: (
    snapshot: AdmissionSnapshot
  ) => Effect.Effect<AdmissionWrite<A>, AdmissionStorageError>
) => Effect.Effect<A, AdmissionStorageError>;

const toStorageError = (
  operation: AdmissionStorageError["operation"],
  identity: string,
  error: Schema.SchemaError
) =>
  new AdmissionStorageError({
    identity,
    operation,
    reason: error.message,
  });

export const decodeStoredAdmissionRecord = Schema.decodeEffect(
  AdmissionRecordSchema
);

export const makeAdmissionLedger = (
  transaction: AdmissionTransaction
): AdmissionLedgerService =>
  AdmissionLedger.of({
    claim: Effect.fn("AdmissionLedger.claim")(function* claim(
      input: ClaimAdmissionInput
    ) {
      const key = yield* decodeAdmissionKey(input.key).pipe(
        Effect.mapError((error) =>
          toStorageError("claim", input.key.sourceRevision, error)
        )
      );

      const identity = admissionKeyString(key);

      const maxPairsPerPass = yield* decodeMaxPairs(input.maxPairsPerPass).pipe(
        Effect.mapError((error) => toStorageError("claim", identity, error))
      );

      const now = yield* Clock.currentTimeMillis;

      return yield* transaction(identity, input.passId, (snapshot) =>
        Effect.succeed(
          applyClaimTransition(snapshot, key, maxPairsPerPass, now)
        )
      );
    }),
    complete: Effect.fn("AdmissionLedger.complete")(function* complete(
      input: CompleteAdmissionInput
    ) {
      const key = yield* decodeAdmissionKey(input.key).pipe(
        Effect.mapError((error) =>
          toStorageError("complete", input.key.sourceRevision, error)
        )
      );

      const identity = admissionKeyString(key);
      const now = yield* Clock.currentTimeMillis;

      return yield* transaction(
        identity,
        null,
        Effect.fnUntraced(function* applyComplete(snapshot) {
          const transition = applyCompleteTransition(
            snapshot,
            input.outcome,
            input.requestIds,
            now
          );

          if (transition === null) {
            return yield* new AdmissionStorageError({
              identity,
              operation: "complete",
              reason: "Cannot complete an unclaimed admission identity",
            });
          }

          return transition;
        })
      );
    }),
    fail: Effect.fn("AdmissionLedger.fail")(function* fail(
      input: FailAdmissionInput
    ) {
      const key = yield* decodeAdmissionKey(input.key).pipe(
        Effect.mapError((error) =>
          toStorageError("fail", input.key.sourceRevision, error)
        )
      );

      const identity = admissionKeyString(key);
      const now = yield* Clock.currentTimeMillis;

      return yield* transaction(
        identity,
        null,
        Effect.fnUntraced(function* applyFail(snapshot) {
          const transition = applyFailTransition(
            snapshot,
            input.failureTag,
            input.requestIds,
            now
          );

          if (transition === null) {
            return yield* new AdmissionStorageError({
              identity,
              operation: "fail",
              reason: "Cannot fail an unclaimed admission identity",
            });
          }

          return transition;
        })
      );
    }),
    passStats: Effect.fn("AdmissionLedger.passStats")(function* passStats(
      passId: string
    ) {
      return yield* transaction(passId, passId, (snapshot) =>
        Effect.succeed({
          result: {
            claimed: snapshot.passClaimed,
            deferred: snapshot.passDeferred,
            passId,
          },
        })
      );
    }),
    read: Effect.fn("AdmissionLedger.read")(function* read(key: AdmissionKey) {
      const decoded = yield* decodeAdmissionKey(key).pipe(
        Effect.mapError((error) =>
          toStorageError("read", key.sourceRevision, error)
        )
      );

      const identity = admissionKeyString(decoded);

      return yield* transaction(identity, null, (snapshot) =>
        Effect.succeed({ result: snapshot.record })
      );
    }),
  });

interface MemoryStore {
  readonly passes: HashMap.HashMap<
    string,
    { readonly claimed: number; readonly deferred: number }
  >;
  readonly records: HashMap.HashMap<string, AdmissionRecord>;
}

export const makeMemoryAdmissionLedger = Effect.fnUntraced(
  function* makeMemoryAdmissionLedger() {
    const store = yield* SynchronizedRef.make<MemoryStore>({
      passes: HashMap.empty(),
      records: HashMap.empty(),
    });

    return makeAdmissionLedger((identity, passId, run) =>
      SynchronizedRef.modifyEffect(store, (current) => {
        const record = HashMap.get(current.records, identity);

        const pass =
          passId === null
            ? { claimed: 0, deferred: 0 }
            : Option.getOrElse(HashMap.get(current.passes, passId), () => ({
                claimed: 0,
                deferred: 0,
              }));

        return run({
          passClaimed: pass.claimed,
          passDeferred: pass.deferred,
          record,
        }).pipe(
          Effect.map((write) => {
            const nextRecords =
              write.nextRecord === undefined
                ? current.records
                : HashMap.set(current.records, identity, write.nextRecord);

            const nextPasses =
              passId !== null &&
              (write.nextPassClaimed !== undefined ||
                write.nextPassDeferred !== undefined)
                ? HashMap.set(current.passes, passId, {
                    claimed: write.nextPassClaimed ?? pass.claimed,
                    deferred: write.nextPassDeferred ?? pass.deferred,
                  })
                : current.passes;

            return [
              write.result,
              { passes: nextPasses, records: nextRecords },
            ] as const;
          })
        );
      })
    );
  }
);

export const memoryAdmissionLedgerLayer: Layer.Layer<AdmissionLedger> =
  Layer.effect(AdmissionLedger, makeMemoryAdmissionLedger());
