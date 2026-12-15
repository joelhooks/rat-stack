import { Clock, Effect, Schema } from "effect";

export const OUTBOX_KEY = "join-index-outbox";

export const INDEX_ID_KEY = "join-index-id";

export const PENDING_PREFIX = "pending:";

const SubmissionId = Schema.NonEmptyString.check(Schema.isMaxLength(256));

const Revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const PendingRevision = Schema.Struct({
  seq: Revision,
  wanted: Schema.Boolean,
});

export const JoinOutbox = Schema.Struct({
  ...PendingRevision.fields,
  ackedSeq: Revision,
}).check(Schema.makeFilter((row) => row.ackedSeq <= row.seq));

const decodeOutbox = Schema.decodeUnknownEffect(Schema.UndefinedOr(JoinOutbox));

const decodeId = Schema.decodeUnknownEffect(SubmissionId);

const decodeRevision = Schema.decodeUnknownEffect(
  Schema.UndefinedOr(PendingRevision)
);

const decodeUpdate = Schema.decodeUnknownEffect(PendingRevision);

export interface PendingTransaction {
  readonly get: (key: string) => Effect.Effect<unknown>;
  readonly put: (key: string, value: Schema.Json) => Effect.Effect<void>;
  readonly delete: (key: string) => Effect.Effect<unknown>;
}

export interface JoinTransaction extends PendingTransaction {
  readonly setAlarm: (at: number) => Effect.Effect<void>;
  readonly deleteAlarm: () => Effect.Effect<void>;
}

export interface JoinCellStorage {
  readonly transaction: <A>(
    body: (tx: JoinTransaction) => Effect.Effect<A>
  ) => Effect.Effect<A>;
}

export type ApplyPending = (
  id: string,
  seq: number,
  wanted: boolean
) => Effect.Effect<unknown>;

export const applyPendingRevision = Effect.fn("InterestIndex.applyPending")(
  function* applyPendingRevision(
    tx: PendingTransaction,
    submissionId: string,
    seq: number,
    wanted: boolean
  ) {
    const id = yield* decodeId(submissionId).pipe(Effect.orDie);
    const update = yield* decodeUpdate({ seq, wanted }).pipe(Effect.orDie);
    const key = `pending-revision:${id}`;
    const prior = yield* decodeRevision(yield* tx.get(key)).pipe(Effect.orDie);

    if (prior !== undefined && seq < prior.seq) {
      return "stale" as const;
    }

    if (prior !== undefined && seq === prior.seq) {
      if (prior.wanted !== wanted) {
        return yield* Effect.die(
          new Error(
            "Conflicting pending revision. A sequence identifies one committed decision. Fix: inspect `join-index-outbox` before replay."
          )
        );
      }

      return "duplicate" as const;
    }

    yield* tx.put(key, update);

    yield* wanted
      ? tx.put(PENDING_PREFIX + id, id)
      : tx.delete(PENDING_PREFIX + id);

    return "applied" as const;
  }
);

export const readOutbox = (tx: JoinTransaction) =>
  tx.get(OUTBOX_KEY).pipe(Effect.flatMap(decodeOutbox), Effect.orDie);

const reconcile = Effect.fnUntraced(function* reconcile(
  tx: JoinTransaction,
  deadline: number | undefined,
  row: typeof JoinOutbox.Type | undefined
) {
  const dirty = row !== undefined && row.ackedSeq < row.seq;

  const next = dirty
    ? Math.min(deadline ?? Infinity, (yield* Clock.currentTimeMillis) + 1000)
    : deadline;

  yield* next === undefined ? tx.deleteAlarm() : tx.setAlarm(next);
});

export const commitPending = Effect.fnUntraced(function* commitPending(
  tx: JoinTransaction,
  submissionId: string,
  wanted: boolean,
  deadline?: number
) {
  const id = yield* decodeId(submissionId).pipe(Effect.orDie);
  const held = yield* tx.get(INDEX_ID_KEY);

  if (held !== undefined && held !== id) {
    return yield* Effect.die(
      new Error(
        "Join submission mismatch. Each cell owns one submission. Fix: check `join-index-id`."
      )
    );
  }

  const prior = yield* readOutbox(tx);

  const row = yield* Schema.decodeEffect(JoinOutbox)({
    seq: (prior?.seq ?? 0) + 1,
    wanted,
    ackedSeq: prior?.ackedSeq ?? 0,
  }).pipe(Effect.orDie);

  if (held === undefined) {
    yield* tx.put(INDEX_ID_KEY, id);
  }

  yield* tx.put(OUTBOX_KEY, row);

  return yield* reconcile(tx, deadline, row);
});

export const joinOutboxAlarm = (
  storage: JoinCellStorage,
  expireAndReadDeadline: (
    tx: JoinTransaction
  ) => Effect.Effect<number | undefined>,
  apply: ApplyPending
) => {
  const visit = (ack?: number) =>
    storage.transaction((tx) =>
      Effect.gen(function* reconcileCurrent() {
        const deadline = yield* expireAndReadDeadline(tx);
        let row = yield* readOutbox(tx);

        if (row !== undefined && row.seq === ack) {
          row = { ...row, ackedSeq: ack };
          yield* tx.put(OUTBOX_KEY, row);
        }

        yield* reconcile(tx, deadline, row);

        if (row === undefined || row.ackedSeq === row.seq) {
          return yield* Effect.undefined;
        }

        const id = yield* decodeId(yield* tx.get(INDEX_ID_KEY)).pipe(
          Effect.orDie
        );

        return { id, ...row };
      })
    );

  return Effect.fn("JoinContactCell.alarm")(function* alarm() {
    const pending = yield* visit();

    if (pending === undefined) {
      return;
    }

    const applied = yield* apply(pending.id, pending.seq, pending.wanted).pipe(
      Effect.as(true),
      Effect.catchCause(() => Effect.succeed(false))
    );

    if (applied) {
      yield* visit(pending.seq);
    }
  });
};
