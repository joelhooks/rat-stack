import { Context, Effect, Predicate, Schema as S, Array as Arr } from "effect";

import {
  HandOver,
  RecordChecks,
  RecordHandover,
  DraftChanged,
} from "./commands.ts";
import type { Host } from "./host.ts";
import { bounded } from "./limits.ts";
import { current } from "./ports.ts";
import { Actor, initial, problem, Refused, State } from "./values.ts";
import type { ActorValue, AnswerValue } from "./values.ts";

export const deferDelivery = Context.Reference<boolean>(
  "BroadcastDrafts/deferDelivery",
  { defaultValue: () => false }
);

const parallel = { concurrency: 8 };

const app: ActorValue = Actor.cases.App.make({ id: "draft-worker" });

const decodeEvent = S.decodeUnknownSync(DraftChanged);

const decodeState = S.decodeUnknownSync(State);

type DeliveryHost = Pick<Host, "store" | "ports">;

const get = Effect.fnUntraced(function* get(host: DeliveryHost, id: string) {
  const { state } = yield* bounded(host.store.read(id));

  return state === null ? initial : decodeState(state);
});

export const deliverNotices = Effect.fn("BroadcastDrafts.deliverNotices")(
  function* deliverNotices(host: DeliveryHost, onlyId?: string) {
    const pending = yield* bounded(host.store.pending);

    const groups = Arr.groupBy(
      pending.filter((row) => onlyId === undefined || row.id === onlyId),
      (row) => row.id
    );

    return yield* Effect.forEach(
      Object.values(groups),
      (rows) =>
        Effect.exit(
          bounded(
            Effect.gen(function* deliver() {
              for (const { id, event } of rows) {
                const { change, notice } = decodeEvent(event.event);
                const { seq } = event.envelope;

                if (notice) {
                  const recipients = yield* bounded(
                    Effect.suspend(() => host.ports.approvers(notice.channel))
                  ).pipe(Effect.catchCause(() => Effect.succeed([])));

                  const delivery = yield* bounded(
                    host.ports.approval.notify(id, seq, {
                      ...notice,
                      recipients,
                    })
                  );

                  if (recipients.length === 0 && delivery !== "fallback") {
                    throw new Error("Missing fallback delivery");
                  }
                }

                if (
                  Predicate.isTagged(change, "Checked") ||
                  Predicate.isTagged(change, "Released")
                ) {
                  const { stage, revision, destination, versions } = yield* get(
                    host,
                    id
                  );

                  if (
                    Predicate.isTagged(stage, "Ready") &&
                    revision === seq &&
                    destination
                  ) {
                    yield* bounded(
                      host.ports.approval.ask({
                        id,
                        revision,
                        version: versions.length,
                        prepared: stage.prepared,
                        withdrawal: stage.withdrawal,
                        destination,
                        delivery:
                          "Delivery starts a few minutes after handover",
                      })
                    );
                  }
                }

                yield* bounded(host.store.acknowledge(id, seq));
              }
            }),
            20_000
          )
        ),
      parallel
    );
  }
);

export const resume = Effect.fn("BroadcastDrafts.resume")(function* resume(
  host: Host,
  id: string
) {
  const { stage } = yield* get(host, id);

  if (!Predicate.isTagged(stage, "HandingOver")) {
    return;
  }

  const { request } = stage;
  const { key } = request;
  const { store, ports } = host;
  const lookupStarted = yield* bounded(store.now);

  const answer = yield* bounded(
    Effect.suspend(() => ports.sender.lookup(key, request.deadline))
  ).pipe(Effect.catchCause(() => Effect.succeed("silent" as const)));

  const record = Effect.fnUntraced(function* record(
    result: AnswerValue,
    reason?: string
  ) {
    const fields = { key, lookupStarted, answer: result };

    const outcome = yield* Effect.result(
      host.submit(
        app,
        id,
        new RecordHandover(
          reason === undefined ? fields : { ...fields, reason }
        )
      )
    );

    if (Predicate.isTagged(outcome, "Failure")) {
      const latest = yield* get(host, id);

      if (
        result === "accepted" &&
        !(
          Predicate.isTagged(latest.stage, "HandedOver") &&
          latest.stage.request.key === key
        )
      ) {
        return yield* new Refused({
          current: latest.versions.length,
          reason:
            "The sender accepted a mail that could not be recorded. Check before approving again.",
        });
      }

      if (
        Predicate.isTagged(latest.stage, "HandingOver") &&
        latest.stage.request.key === key
      ) {
        return yield* outcome.failure;
      }
    }

    return outcome;
  });

  if (answer !== "unknown" || lookupStarted > request.deadline) {
    yield* record(answer);

    return;
  }

  const listed = yield* bounded(
    Effect.suspend(() => ports.approvers(request.channel))
  ).pipe(
    Effect.map((ids) => ids.includes(request.person)),
    Effect.catchCause(() => Effect.succeed(null))
  );

  if (listed !== true) {
    yield* record(
      "silent",
      listed === null ? "Approver list unavailable" : "Approver removed"
    );

    return;
  }

  const live = yield* Effect.result(current(ports, id, request.mail));

  if (Predicate.isTagged(live, "Failure")) {
    yield* record("silent", live.failure);

    return;
  }

  const reason = yield* problem(
    id,
    request,
    live.success,
    yield* bounded(store.now)
  );

  if (reason !== null) {
    yield* record("unknown", reason);

    return;
  }

  const latest = yield* get(host, id);

  if (
    !Predicate.isTagged(latest.stage, "HandingOver") ||
    latest.stage.request.key !== key
  ) {
    return;
  }

  if ((yield* bounded(store.now)) > request.deadline) {
    yield* record("unknown", "Approval expired during lookup");

    return;
  }

  yield* record(
    yield* bounded(Effect.suspend(() => ports.sender.offer(request))).pipe(
      Effect.catchCause(() => Effect.succeed("silent" as const))
    )
  );
});

const advance = Effect.fnUntraced(function* advance(host: Host, id: string) {
  const { stage, destination, versions, revision } = yield* get(host, id);

  const superseded = Effect.fnUntraced(function* superseded(
    task: ReturnType<Host["submit"]>
  ) {
    const outcome = yield* Effect.result(task);

    if (
      Predicate.isTagged(outcome, "Failure") &&
      (yield* get(host, id)).revision === revision
    ) {
      return yield* outcome.failure;
    }

    return outcome;
  });

  const newest = versions.at(-1);

  if (Predicate.isTagged(stage, "Preparing") && newest && destination) {
    const result = yield* bounded(
      host.ports.checks.prepare(newest.text, destination)
    );

    yield* host
      .submit(
        app,
        id,
        new RecordChecks({
          attempt: stage.attempt,
          version: versions.length,
          result,
        })
      )
      .pipe(superseded);
  }

  if (
    Predicate.isTagged(stage, "Approved") &&
    stage.approval.due <= (yield* bounded(host.store.now))
  ) {
    yield* host
      .submit(app, id, new HandOver({ key: stage.approval.key }))
      .pipe(superseded);
  }

  yield* resume(host, id);
});

export const wake = Effect.fn("BroadcastDrafts.wake")(function* wake(
  host: Host,
  id: string
) {
  const deferred = yield* deferDelivery;
  yield* bounded(
    advance(host, id).pipe(Effect.provideService(deferDelivery, true)),
    90_000
  );

  if (!deferred) {
    yield* deliverNotices(host, id);
  }
});

export const sweep = Effect.fn("BroadcastDrafts.sweep")(function* sweep(
  host: Host
) {
  const ids = yield* bounded(host.store.ids);

  const rows = yield* Effect.forEach(
    ids,
    (id) =>
      get(host, id).pipe(
        Effect.map(({ stage }) => ({
          id,
          prepare: Predicate.isTagged(stage, "Preparing"),
        })),
        Effect.catchCause(() => Effect.succeed({ id, prepare: false }))
      ),
    parallel
  );

  const run = (prepare: boolean) =>
    Effect.forEach(
      rows.filter((row) => row.prepare === prepare),
      ({ id }) =>
        Effect.exit(
          wake(host, id).pipe(Effect.provideService(deferDelivery, true))
        ),
      parallel
    );

  const sends = yield* run(false);
  const preparations = yield* run(true);

  return [...sends, ...preparations, ...(yield* deliverNotices(host))];
});
