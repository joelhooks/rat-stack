import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  DecisionActor,
  DecisionActorPrincipal,
} from "./decision-actor.context.ts";
import type { DecisionActorTag } from "./decision-actor.context.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import type { CardRecord } from "./values.ts";

const person = ["Person"] as const;

export const authority = {
  ProposeDecision: ["Desk"],
  ReportProgress: ["Desk", "Switchboard"],
  OpenDecision: ["Switchboard"],
  TriageDecision: ["Switchboard"],
  AnnotateDecision: ["Switchboard", "SideChatAgent"],
  WakeDecision: ["Switchboard", "SideChatAgent"],
  CloseDecision: ["Switchboard"],
  PostBulletin: ["Switchboard"],
  EditDecision: person,
  TakeBackEdit: person,
  NoteDecision: person,
  SubmitDecision: person,
  UndoDecision: person,
  SnoozeDecision: person,
  SleepForInvestigation: person,
  RetierDecision: person,
  AckBulletin: person,
  GetDecision: ["Desk", "Switchboard", "SideChatAgent", ...person],
  ListInbox: ["Desk", "Switchboard", ...person],
  GetCounts: ["Switchboard", ...person],
  ListProposals: ["Desk", "Switchboard"],
  ListBulletins: ["Switchboard", ...person],
} as const satisfies Readonly<Record<string, readonly DecisionActorTag[]>>;

export type DecisionAction = keyof typeof authority;

type Actor = typeof DecisionActor.Type;

type Card = typeof CardRecord.Type;

export const shownToPerson = (record: Pick<Card, "openedAt">) =>
  record.openedAt !== undefined;

const isOwnSideChat = (
  record: Card,
  { decisionId, threadId }: typeof DecisionActor.cases.SideChatAgent.Type
) => record.id === decisionId && record.sideChatRef?.threadId === threadId;

const canSee = (actor: Actor, record: Card) =>
  DecisionActor.match(actor, {
    Desk: ({ deskName }) => record.ownerDesk === deskName,
    Switchboard: () => true,
    SideChatAgent: (agent) => isOwnSideChat(record, agent),
    Person: () => shownToPerson(record),
  });

export const visibleRecord = (actor: Actor, record: Card | null) =>
  record !== null && canSee(actor, record) ? record : null;

export const deskOf = DecisionActor.match({
  Desk: ({ deskName }) => Option.some(deskName),
  Switchboard: () => Option.none<string>(),
  SideChatAgent: () => Option.none<string>(),
  Person: () => Option.none<string>(),
});

const allows = (action: DecisionAction, tag: DecisionActorTag) => {
  const allowed: readonly DecisionActorTag[] = authority[action];

  return allowed.includes(tag);
};

const inScope = (actor: Actor, record: Card | null) =>
  DecisionActor.match(actor, {
    Desk: ({ deskName }) => record === null || record.ownerDesk === deskName,
    Switchboard: () => true,
    SideChatAgent: (agent) => record !== null && isOwnSideChat(record, agent),
    Person: () => true,
  });

export const permit = Effect.fn("DecisionAuthority.permit")(function* permit(
  action: DecisionAction,
  actor: Actor,
  record: Card | null
) {
  if (!allows(action, actor._tag)) {
    return yield* new Unauthorized({
      action,
      reason: "principal",
      record: visibleRecord(actor, record),
    });
  }

  if (!inScope(actor, record)) {
    return yield* new Unauthorized({ action, reason: "scope", record: null });
  }

  return actor;
});

export const authorize = Effect.fn("DecisionAuthority.authorize")(
  function* authorize(action: DecisionAction, record: Card | null) {
    return yield* permit(action, yield* DecisionActorPrincipal, record);
  }
);

export const authorizeRead = Effect.fn("DecisionAuthority.authorizeRead")(
  function* authorizeRead(action: DecisionAction, record: Card | null = null) {
    const actor = yield* Effect.serviceOption(DecisionActorPrincipal);

    if (Option.isNone(actor)) {
      return yield* new Unauthorized({
        action,
        reason: "unauthenticated",
        record: null,
      });
    }

    return yield* permit(action, actor.value, record);
  }
);
