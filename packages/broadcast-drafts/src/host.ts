import { Platform } from "@alchemy.run/domain/Platform";
import type {
  AggregateKit,
  AggregateStore,
  SendResult,
} from "@alchemy.run/domain/Platform";
import { Context, Effect, Layer, Predicate, Schema as S, Stream } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { Draft, permitted } from "./aggregate.ts";
import { Caller } from "./caller.ts";
import type { CommandValue } from "./commands.ts";
import { decodeCommand } from "./commands.ts";
import { Evidence } from "./evidence.ts";
import { bounded } from "./limits.ts";
import {
  AgentApi,
  AppApi,
  ApprovalApi,
  BroadcastDrafts,
  handlers,
  ReadApi,
} from "./model.ts";
import { current, DraftStorage } from "./ports.ts";
import type { Ports, Storage } from "./ports.ts";
import { RequireCaller } from "./require-caller.ts";
import type { ActorValue, StateValue } from "./values.ts";
import { Actor, initial, Refused, State, tolerance } from "./values.ts";
import { deliverNotices, deferDelivery } from "./work.ts";

const unsupported = Effect.die(
  new Error(
    "Draft host cannot schedule or project. Supply an outbox and scheduler before adding consumers."
  )
);

const actorOf = S.decodeUnknownSync(Actor);

const stateOf = S.decodeUnknownSync(State);

const Rejected = S.TaggedStruct("Rejected", { rejection: Refused });

const Accepted = S.TaggedStruct("Accepted", {
  receipt: S.Struct({
    stream: S.String,
    version: S.Natural,
    events: S.Array(S.Unknown),
    reply: S.Unknown,
  }),
});

const rejected = (reason: string): SendResult =>
  Rejected.make({ rejection: new Refused({ current: 0, reason }) });

const needsChecks = (
  input: CommandValue,
  stage: StateValue["stage"],
  now: number
) => {
  if (
    Predicate.isTagged(input, "Approve") &&
    Predicate.isTagged(stage, "Ready")
  ) {
    return input.due <= now && now <= input.due + tolerance;
  }

  return (
    Predicate.isTagged(input, "HandOver") &&
    Predicate.isTagged(stage, "Approved") &&
    stage.approval.key === input.key &&
    now >= stage.approval.due &&
    now <= stage.approval.deadline
  );
};

const membership = Effect.fnUntraced(function* membership(
  ports: Ports,
  actor: ActorValue,
  stage: StateValue["stage"],
  signing: boolean,
  checking: boolean
) {
  if (signing && Predicate.isTagged(actor, "Person")) {
    return yield* listedOn(ports, actor.channel, actor.id);
  }

  if (checking && Predicate.isTagged(stage, "Approved")) {
    return yield* listedOn(
      ports,
      stage.approval.channel,
      stage.approval.person
    );
  }

  return false;
});

const listedOn = Effect.fn("BroadcastDrafts.membership")(
  (ports: Ports, channel: string, id: string) =>
    bounded(Effect.suspend(() => ports.approvers(channel))).pipe(
      Effect.map((ids) => ids.includes(id)),
      Effect.catchCause(() => Effect.succeed(null))
    )
);

const aggregate = (
  store: Storage,
  ports: Ports,
  kit: AggregateKit
): AggregateStore => {
  const send: AggregateStore["send"] = Effect.fn("BroadcastDrafts.transact")(
    function* send(id, command, meta) {
      const actor = actorOf(meta.context[Caller.key]);
      const input = yield* decodeCommand(command).pipe(Effect.orDie);

      if (!permitted(actor, true, input._tag)) {
        return rejected("Not authorized");
      }

      if (!meta.commandId) {
        return rejected("A command key is required");
      }

      const fingerprint = JSON.stringify([actor, input]);

      const outcome = yield* bounded(
        store.transact(
          id,
          meta.commandId,
          Effect.fnUntraced(function* commit(snapshot, previous) {
            const { stage } =
              snapshot.state === null ? initial : stateOf(snapshot.state);

            const now = yield* bounded(store.now);

            const signing =
              Predicate.isTagged(input, "Approve") ||
              Predicate.isTagged(input, "TakeBackApproval");

            const checking = needsChecks(input, stage, now);

            const listed = yield* membership(
              ports,
              actor,
              stage,
              signing,
              checking
            );

            if (signing && listed === null) {
              if (Predicate.isTagged(input, "TakeBackApproval")) {
                return rejected(
                  "Cannot read the list; the mail is not stopped. Try again, or discard the draft before handover to stop it now."
                );
              }

              return rejected(
                previous && previous.fingerprint === fingerprint
                  ? "Cannot read the list; your click may already count"
                  : "Cannot read the list; try again with the same command ID"
              );
            }

            if (signing && listed !== true) {
              return rejected("Not authorized");
            }

            if (previous) {
              return previous.fingerprint === fingerprint
                ? previous.result
                : rejected("Command key reused with different content");
            }

            const live =
              checking &&
              listed === true &&
              (Predicate.isTagged(stage, "Approved") ||
                Predicate.isTagged(stage, "Ready"))
                ? yield* current(ports, id, stage.prepared.mail).pipe(
                    Effect.orDie
                  )
                : null;

            const source =
              Predicate.isTagged(input, "CreateDraft") ||
              Predicate.isTagged(input, "EditDraft")
                ? yield* bounded(ports.source(id, actor))
                : null;

            const result = yield* kit.handle({
              ...snapshot,
              ...meta,
              id,
              command,
              now,
              context: {
                [Caller.key]: actor,
                [Evidence.key]: { listed, live, source },
              },
            });

            if (Predicate.isTagged(result, "Rejected")) {
              return { ...snapshot, fingerprint, result, events: [] };
            }

            if (result.deliveries.length) {
              return yield* unsupported;
            }

            const { state, version, events, reply } = result;

            const accepted: SendResult = Accepted.make({
              receipt: {
                stream: `${kit.name}/${id}`,
                version,
                events: events.map((e) => e.event),
                reply,
              },
            });

            return { state, version, events, fingerprint, result: accepted };
          })
        ),
        25_000
      );

      if (Predicate.isTagged(outcome, "Accepted") && !(yield* deferDelivery)) {
        yield* Effect.exit(
          bounded(deliverNotices({ store, ports }, id), 15_000)
        );
      }

      return outcome;
    }
  );

  return {
    state: (id) => bounded(store.read(id)),
    send,
    schedule: () => unsupported,
    unschedule: () => unsupported,
    changes: () => Stream.fromEffect(unsupported),
    tail: () => Stream.fromEffect(unsupported),
  };
};

export const hostLayer = (store: Storage, ports: Ports) =>
  BroadcastDrafts.layer(handlers).pipe(
    Layer.provide(
      Layer.mergeAll(
        SecureRandom.layerWebCrypto,
        Layer.succeed(DraftStorage, store),
        Layer.succeed(
          Platform,
          Platform.of({
            model: Effect.fn("BroadcastDrafts.model")(
              ({ modelName }: { readonly modelName: string }) =>
                modelName === BroadcastDrafts.modelName
                  ? Effect.succeed({
                      aggregate: (definition, kit) =>
                        definition.aggregateName === Draft.aggregateName &&
                        !kit.targets.length
                          ? Effect.succeed(aggregate(store, ports, kit))
                          : unsupported,
                      view: () => unsupported,
                      policy: () => unsupported,
                      projection: () => unsupported,
                      stream: () => unsupported,
                    })
                  : unsupported
            ),
          })
        )
      )
    )
  );

export const openHost = Effect.fn("BroadcastDrafts.open")(function* openHost(
  store: Storage,
  ports: Ports
) {
  const context = yield* Layer.build(hostLayer(store, ports));
  const drafts = Context.get(context, Draft);

  const as = (actor: ActorValue) =>
    Layer.merge(
      Layer.succeedContext(context),
      Layer.succeed(RequireCaller, (effect) =>
        Effect.provideService(effect, Caller, actor).pipe(
          Effect.provideService(Evidence, {
            listed: false,
            live: null,
            source: null,
          })
        )
      )
    );

  const submit = Effect.fn("BroadcastDrafts.submit")(function* submit(
    actor: ActorValue,
    id: string,
    raw: typeof S.Unknown.Type,
    commandId?: string
  ) {
    const command = yield* decodeCommand(raw).pipe(
      Effect.mapError(
        (error) => new Refused({ reason: error.message, current: 0 })
      )
    );

    if (
      (Predicate.isTagged(command, "Approve") ||
        Predicate.isTagged(command, "TakeBackApproval")) &&
      (commandId === undefined || commandId.length === 0)
    ) {
      return yield* new Refused({
        current: 0,
        reason: "A command key is required",
      });
    }

    return yield* drafts
      .send(id, command, commandId === undefined ? {} : { commandId })
      .pipe(
        Effect.provideService(Caller, actor),
        Effect.provideService(Evidence, {
          listed: false,
          live: null,
          source: null,
        })
      );
  });

  return {
    store,
    ports,
    submit,
    read: (actor: ActorValue) =>
      ReadApi.clientInProcess.pipe(Effect.provide(as(actor))),
    agent: (actor: ActorValue) =>
      AgentApi.clientInProcess.pipe(Effect.provide(as(actor))),
    approval: (actor: ActorValue) =>
      ApprovalApi.clientInProcess.pipe(Effect.provide(as(actor))),
    app: (actor: ActorValue) =>
      AppApi.clientInProcess.pipe(Effect.provide(as(actor))),
  };
});

export type Host = Effect.Success<ReturnType<typeof openHost>>;
