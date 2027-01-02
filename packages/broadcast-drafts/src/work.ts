import { Effect, Predicate, Schema as S } from "effect";

import {
  HandOver,
  RecordChecks,
  RecordHandover,
  DraftChanged,
} from "./commands.ts";
import type { Host } from "./host.ts";
import { current } from "./ports.ts";
import { Actor, initial, problem, State } from "./values.ts";
import type { ActorValue, AnswerValue } from "./values.ts";

const app: ActorValue = Actor.cases.App.make({ id: "draft-worker" });

const decodeEvent = S.decodeUnknownSync(DraftChanged);

const decodeState = S.decodeUnknownSync(State);

type DeliveryHost = Pick<Host, "store" | "ports">;

const get = Effect.fnUntraced(function* get(host: DeliveryHost, id: string) {
  const { state } = yield* host.store.read(id);

  return state === null ? initial : decodeState(state);
});

export const deliverNotices = Effect.fn("BroadcastDrafts.deliverNotices")(
  function* deliverNotices(host: DeliveryHost, onlyId?: string) {
    for (const { id, event } of yield* host.store.pending) {
      if (onlyId !== undefined && id !== onlyId) {
        continue;
      }

      const { change, notice } = decodeEvent(event.event);
      const { seq } = event.envelope;

      if (notice) {
        yield* host.ports.approval.notify(id, seq, notice);
      }

      if (
        Predicate.isTagged(change, "Checked") ||
        Predicate.isTagged(change, "Released")
      ) {
        const { stage, revision, destination, versions } = yield* get(host, id);

        if (
          Predicate.isTagged(stage, "Ready") &&
          revision === seq &&
          destination
        ) {
          yield* host.ports.approval.ask({
            id,
            revision,
            version: versions.length,
            prepared: stage.prepared,
            destination,
            delivery: "Delivery starts a few minutes after handover",
          });
        }
      }

      yield* host.store.acknowledge(id, seq);
    }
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
  const lookupStarted = yield* store.now;
  const answer = yield* ports.sender.lookup(key);

  const record = (result: AnswerValue, reason?: string) =>
    host.submit(
      app,
      id,
      new RecordHandover({
        key,
        lookupStarted,
        answer: result,
        ...(reason === undefined ? undefined : { reason }),
      })
    );

  if (answer !== "unknown" || lookupStarted > request.deadline) {
    yield* record(answer);

    return;
  }

  const live = yield* current(ports, id, request.mail);
  const reason = yield* problem(request, live, yield* store.now);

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

  if ((yield* store.now) > request.deadline) {
    yield* record("unknown", "Approval expired during lookup");

    return;
  }

  yield* record(yield* ports.sender.offer(request));
});

export const wake = Effect.fn("BroadcastDrafts.wake")(function* wake(
  host: Host,
  id: string
) {
  const { stage, destination, versions } = yield* get(host, id);
  const newest = versions.at(-1);

  if (Predicate.isTagged(stage, "Preparing") && newest && destination) {
    const result = yield* host.ports.checks.prepare(newest.text, destination);
    yield* host.submit(
      app,
      id,
      new RecordChecks({
        attempt: stage.attempt,
        version: versions.length,
        result,
      })
    );
  }

  if (
    Predicate.isTagged(stage, "Approved") &&
    stage.approval.due <= (yield* host.store.now)
  ) {
    yield* host.submit(app, id, new HandOver({ key: stage.approval.key }));
  }

  yield* resume(host, id);
});

export const sweep = Effect.fn("BroadcastDrafts.sweep")(function* sweep(
  host: Host
) {
  const ids = yield* host.store.ids;
  const outcomes = [];

  for (const id of ids) {
    outcomes.push(yield* Effect.exit(wake(host, id)));
  }

  yield* deliverNotices(host);

  return outcomes;
});
