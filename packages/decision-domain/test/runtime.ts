import * as InMemory from "@alchemy.run/domain/InMemory";
import { Context, Effect, Layer, Schema } from "effect";

import type { AlreadyClosed } from "../src/already-closed.rejection.ts";
import { Bulletin } from "../src/bulletin.aggregate.ts";
import type { ChoicesChanged } from "../src/choices-changed.rejection.ts";
import { BulletinCommand, observeCard } from "../src/conformance.ts";
import type {
  DecisionDomainAdapter,
  DecisionDomainStep,
  DecisionDomainVector,
} from "../src/conformance.ts";
import {
  DecisionActor,
  DecisionActorPrincipal,
} from "../src/decision-actor.context.ts";
import { RequireDecisionActor } from "../src/decision-actor.middleware.ts";
import { DecisionCard } from "../src/decision-card.aggregate.ts";
import {
  DecisionDomain,
  DecisionDomainHandlers,
} from "../src/decision-domain.model.ts";
import { DeskApi } from "../src/desk-api.api.ts";
import type { GuardRequired } from "../src/guard-required.rejection.ts";
import { openInboxMemory } from "../src/inbox-memory.ts";
import { InboxStore } from "../src/inbox-store.ts";
import type { CardIndexRow } from "../src/inbox-store.ts";
import type { Incomplete } from "../src/incomplete.rejection.ts";
import type { NotFound } from "../src/not-found.rejection.ts";
import { PersonApi } from "../src/person-api.api.ts";
import { SideChatApi } from "../src/side-chat-api.api.ts";
import type { SideChatTaken } from "../src/side-chat-taken.rejection.ts";
import type { SpecificsChanged } from "../src/specifics-changed.rejection.ts";
import type { SubmissionConflict } from "../src/submission-conflict.rejection.ts";
import { SwitchboardApi } from "../src/switchboard-api.api.ts";
import type { Unauthorized } from "../src/unauthorized.rejection.ts";
import type { UndoTooLate } from "../src/undo-too-late.rejection.ts";
import { WakeDelivery } from "../src/wake-delivery.external.ts";
import type { Wake } from "../src/wake-schedule.ts";

type Step = typeof DecisionDomainStep.Type;

type Actor = typeof DecisionActor.Type;

export const person = DecisionActor.cases.Person.make({ personId: "person-1" });

export const switchboard = DecisionActor.cases.Switchboard.make({});

export const desk = (deskName: string) =>
  DecisionActor.cases.Desk.make({ deskName });

const isBulletinCommand = Schema.is(BulletinCommand);

type Refusal =
  | AlreadyClosed
  | ChoicesChanged
  | GuardRequired
  | Incomplete
  | NotFound
  | SideChatTaken
  | SpecificsChanged
  | SubmissionConflict
  | Unauthorized
  | UndoTooLate;

const settle = (
  sent: Effect.Effect<
    { readonly version: number; readonly changed: boolean },
    Refusal,
    DecisionActorPrincipal
  >,
  actor: Actor
) =>
  sent.pipe(
    Effect.match({
      onFailure: ({ _tag }) => _tag,
      onSuccess: ({ changed }) => (changed ? "changed" : "unchanged"),
    }),
    Effect.provideService(DecisionActorPrincipal, actor)
  );

export const startRuntime = Effect.fnUntraced(function* startRuntime() {
  const clock = { now: 0 };
  const wakes: (typeof Wake.Type)[] = [];
  const rows: CardIndexRow[] = [];
  const platform = InMemory.make({ manual: true, now: () => clock.now });
  const memory = yield* openInboxMemory;

  const store = Layer.succeed(InboxStore, {
    ...memory.service,
    recordCards: Effect.fnUntraced(function* recordCards(
      batch: readonly CardIndexRow[]
    ) {
      rows.push(...batch);

      yield* memory.service.recordCards(batch);
    }),
  });

  const delivery = WakeDelivery.toLayer(
    Effect.succeed({
      wake: (wake) =>
        Effect.sync(() => {
          wakes.push(wake);
        }),
    })
  );

  const model = yield* Layer.build(
    DecisionDomain.layer(DecisionDomainHandlers).pipe(
      Layer.provide(Layer.mergeAll(platform.layer, store, delivery))
    )
  );

  const cards = Context.get(model, DecisionCard);
  const bulletins = Context.get(model, Bulletin);

  const moveTo = Effect.fnUntraced(function* moveTo(at: number) {
    clock.now = Math.max(clock.now, at);
    yield* platform.control.drain;
  });

  const step = Effect.fnUntraced(function* step({
    actor,
    at,
    send,
    target,
  }: Step) {
    yield* moveTo(at);

    const outcome = yield* isBulletinCommand(send)
      ? settle(
          bulletins.send(target, send).pipe(
            Effect.map(({ events, version }) => ({
              changed: events.length > 0,
              version,
            }))
          ),
          actor
        )
      : settle(
          cards.send(target, send).pipe(
            Effect.map(({ events, version }) => ({
              changed: events.length > 0,
              version,
            }))
          ),
          actor
        );

    yield* platform.control.drain;

    return outcome;
  });

  const signedInAs = (actor: Actor) =>
    Layer.merge(
      Layer.succeedContext(model),
      Layer.succeed(RequireDecisionActor, (effect) =>
        Effect.provideService(effect, DecisionActorPrincipal, actor)
      )
    );

  return {
    cards,
    clock,
    deskApi: (actor: Actor) =>
      DeskApi.clientInProcess.pipe(Effect.provide(signedInAs(actor))),
    failures: platform.control.failures,
    memory,
    moveTo,
    personApi: (actor: Actor) =>
      PersonApi.clientInProcess.pipe(Effect.provide(signedInAs(actor))),
    rows,
    sideChatApi: (actor: Actor) =>
      SideChatApi.clientInProcess.pipe(Effect.provide(signedInAs(actor))),
    step,
    switchboardApi: (actor: Actor) =>
      SwitchboardApi.clientInProcess.pipe(Effect.provide(signedInAs(actor))),
    wakes,
  };
});

export const openRuntime = Effect.fnUntraced(function* openRuntime(
  { cardId, observeAt }: typeof DecisionDomainVector.Type,
  distort: (step: Step) => Step = (step) => step
) {
  const runtime = yield* startRuntime();
  const inbox = yield* runtime.personApi(person);

  const adapter: DecisionDomainAdapter = {
    step: (step) => runtime.step(distort(step)),
    observe: Effect.gen(function* observe() {
      yield* runtime.moveTo(observeAt);
      const { record } = yield* runtime.cards.get(cardId);
      const open = yield* inbox.ListInbox({});
      const unread = yield* inbox.ListBulletins({});

      return {
        card: observeCard(record),
        counts: yield* inbox.GetCounts({}),
        inbox: open.entries.map(({ id }) => id),
        unreadBulletins: unread.entries.length,
        wakes: runtime.wakes.map(({ wakeId }) => wakeId),
      };
    }).pipe(Effect.orDie),
  };

  return adapter;
});
