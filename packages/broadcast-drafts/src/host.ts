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
import { decodeCommand } from "./commands.ts";
import { Evidence } from "./evidence.ts";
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
import type { ActorValue } from "./values.ts";
import { Actor, initial, Refused, State } from "./values.ts";
import { deliverNotices } from "./work.ts";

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

const aggregate = (
  store: Storage,
  ports: Ports,
  kit: AggregateKit
): AggregateStore => {
  const send: AggregateStore["send"] = Effect.fn("BroadcastDrafts.transact")(
    function* send(id, command, meta) {
      const actor = actorOf(meta.context[Caller.key]);
      const input = yield* decodeCommand(command).pipe(Effect.orDie);

      const listed =
        Predicate.isTagged(actor, "Person") &&
        (yield* ports.approvers(actor.channel)).includes(actor.id);

      if (!permitted(actor, listed, input._tag)) {
        return rejected("Not authorized");
      }

      if (!meta.commandId) {
        return rejected("A command key is required");
      }

      const fingerprint = JSON.stringify([actor, input]);

      const outcome = yield* store.transact(
        id,
        meta.commandId,
        Effect.fnUntraced(function* commit(snapshot, previous) {
          if (previous) {
            return previous.fingerprint === fingerprint
              ? previous.result
              : rejected("Command key reused with different content");
          }

          const { stage } =
            snapshot.state === null ? initial : stateOf(snapshot.state);

          const live =
            (Predicate.isTagged(input, "Approve") &&
              Predicate.isTagged(stage, "Ready")) ||
            (Predicate.isTagged(input, "HandOver") &&
              Predicate.isTagged(stage, "Approved"))
              ? yield* current(ports, id, stage.prepared.mail)
              : null;

          const source =
            Predicate.isTagged(input, "CreateDraft") ||
            Predicate.isTagged(input, "EditDraft")
              ? yield* ports.source(id, actor)
              : null;

          const now = yield* store.now;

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
      );

      if (Predicate.isTagged(outcome, "Accepted")) {
        yield* deliverNotices({ store, ports }, id);
      }

      return outcome;
    }
  );

  return {
    state: store.read,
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
