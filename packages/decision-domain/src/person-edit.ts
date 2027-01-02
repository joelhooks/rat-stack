import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { AlreadyClosed } from "./already-closed.rejection.ts";
import { applyPatch, composeBody } from "./card-body.ts";
import type { Card, CardStateValue } from "./card-state.ts";
import { DecisionActor } from "./decision-actor.context.ts";
import { DecisionTriaged } from "./decision-triaged.event.ts";
import { sha256Hex } from "./digest.ts";
import type { EditDecision } from "./edit-decision.command.ts";
import { Incomplete } from "./incomplete.rejection.ts";
import { SideChatTaken } from "./side-chat-taken.rejection.ts";
import { SideChatTied } from "./side-chat-tied.event.ts";
import { SubmissionConflict } from "./submission-conflict.rejection.ts";
import type { TakeBackEdit } from "./take-back-edit.command.ts";
import { EditSnapshot } from "./values.ts";
import type { Choice, PersonTap, SideChatRef } from "./values.ts";
import { checkWrite } from "./write-key.ts";

export const messageUsed = (state: CardStateValue, id: string) =>
  state.submissions.some(
    (entry) => entry.provenance.saidInChat?.messageId === id
  ) ||
  state.record?.personEdits?.some(
    (edit) => edit.saidInChat.messageId === id
  ) === true ||
  state.record?.personNotes?.some(
    (note) => note.saidInChat?.messageId === id
  ) === true;

export const prepareTie = Effect.fnUntraced(function* prepareTie(
  record: Card,
  { surface, saidInChat }: typeof PersonTap.Type,
  sideChatRef: typeof SideChatRef.Type | undefined,
  tiedAt: number,
  actor: typeof DecisionActor.Type
) {
  if (sideChatRef === undefined) {
    return { effective: record, events: [] };
  }

  if (!DecisionActor.guards.Person(actor) || actor.sideChatTie !== true) {
    return yield* new Incomplete({
      record,
      missing: ["Chat ties are off. Open the card to continue."],
    });
  }

  if (
    surface !== "side-chat" ||
    saidInChat?.threadId !== sideChatRef.threadId
  ) {
    return yield* new Incomplete({
      record,
      missing: [
        "Use tieSideChat only on the side-chat surface with a matching saidInChat.threadId.",
      ],
    });
  }

  const bound = record.sideChatRef;

  if (bound !== undefined) {
    if (
      bound.environmentId !== sideChatRef.environmentId ||
      bound.threadId !== sideChatRef.threadId
    ) {
      return yield* new SideChatTaken({ record });
    }

    return { effective: record, events: [] };
  }

  return {
    effective: { ...record, sideChatRef },
    events: [new SideChatTied({ sideChatRef, tiedAt })],
  };
});

export const requireChatChange = Effect.fnUntraced(function* requireChatChange(
  permission: "sideChatEdits" | "sideChatClose",
  actor: typeof DecisionActor.Type,
  state: CardStateValue,
  record: Card,
  provenance: typeof PersonTap.Type,
  words: string,
  tieSideChat: typeof SideChatRef.Type | undefined,
  now: number
) {
  const { surface, saidInChat } = provenance;
  const tie = yield* prepareTie(record, provenance, tieSideChat, now, actor);

  if (record.state === "closed" || record.state === "answered") {
    return yield* new AlreadyClosed({ record });
  }

  if (!DecisionActor.guards.Person(actor) || actor[permission] !== true) {
    return yield* new Incomplete({
      record,
      missing: [
        permission === "sideChatClose"
          ? "Closing cards in chat is off. Leave a note for the desk."
          : "Chat edits are off. Leave a note for the desk.",
      ],
    });
  }

  if (
    surface !== "side-chat" ||
    saidInChat === undefined ||
    saidInChat.threadId !== tie.effective.sideChatRef?.threadId ||
    words.trim() === ""
  ) {
    return yield* new Incomplete({
      record,
      missing: [
        "Provide the person's exact words and saidInChat from this card's thread.",
      ],
    });
  }

  if (messageUsed(state, saidInChat.messageId)) {
    return yield* new SubmissionConflict({ record });
  }

  return { ...tie, saidInChat };
});

const snapshot = ({
  title,
  statusSummary,
  why,
  facts,
  autoExpandContext,
  choices,
  suggest,
}: typeof EditSnapshot.Type) => ({
  title,
  statusSummary,
  why,
  facts,
  autoExpandContext,
  choices,
  suggest,
});

const reserved = (word: string) =>
  ["later", "skip"].includes(word.trim().toLowerCase());

const real = ({ value, label }: typeof Choice.Type) =>
  !reserved(value) && !reserved(label);

const choicesAfter = Effect.fnUntraced(function* choicesAfter(
  record: Card,
  drop: string | undefined
) {
  if (drop === undefined) {
    return record.choices;
  }

  const removed = record.choices.find((choice) => choice.value === drop);

  const [first, ...rest] = record.choices.filter(
    (choice) => choice.value !== drop
  );

  if (
    removed === undefined ||
    !real(removed) ||
    first === undefined ||
    [first, ...rest].filter(real).length < 2
  ) {
    return yield* new Incomplete({
      record,
      missing: [
        "Drop one existing choice other than Later or Skip and keep at least two real choices.",
      ],
    });
  }

  return [first, ...rest] as const;
});

const sameSnapshot = Schema.toEquivalence(EditSnapshot);

const restoreEdit = Effect.fnUntraced(function* restoreEdit(
  record: Card,
  editMessageId: string
) {
  const edits = record.personEdits ?? [];
  const taken = new Set(edits.map((edit) => edit.takesBack));

  const latest = edits.findLast(
    (edit) =>
      edit.takesBack === undefined && !taken.has(edit.saidInChat.messageId)
  );

  if (
    latest?.saidInChat.messageId !== editMessageId ||
    !sameSnapshot(snapshot(record), snapshot(latest.after))
  ) {
    return yield* new SubmissionConflict({ record });
  }

  return { ...record, ...snapshot(latest.before) };
});

const applyEdit = Effect.fnUntraced(function* applyEdit(
  record: Card,
  effective: Card,
  { patch }: EditDecision
) {
  const { title, statusSummary, facts, why, autoExpandContext, dropChoice } =
    patch;

  const choices = yield* choicesAfter(record, dropChoice);

  return applyPatch(
    effective,
    { title, statusSummary, facts, why, autoExpandContext, choices },
    record.bucket
  );
});

export const editDecision = Effect.fnUntraced(function* editDecision(
  actor: typeof DecisionActor.Type,
  state: CardStateValue,
  record: Card,
  command: EditDecision | TakeBackEdit,
  now: number
) {
  const { provenance, note, contentDigest, cardRevision } = command;

  const key = yield* sha256Hex(
    JSON.stringify(["edit", provenance.saidInChat?.messageId])
  );

  const { outcome, write } = yield* checkWrite(
    state.writes,
    command._tag,
    key,
    JSON.stringify(command)
  );

  if (outcome === "replayed") {
    return [];
  }

  const { effective, events, saidInChat } = yield* requireChatChange(
    "sideChatEdits",
    actor,
    state,
    record,
    provenance,
    note,
    "patch" in command ? command.tieSideChat : undefined,
    now
  );

  if (
    outcome === "conflict" ||
    contentDigest !== record.contentDigest ||
    command.contentChangedAt !== record.contentChangedAt ||
    cardRevision !== record.cardRevision
  ) {
    return yield* new SubmissionConflict({ record });
  }

  if (record.guard !== undefined) {
    return yield* new Incomplete({
      record,
      missing: ["Guarded cards cannot be edited. Leave a note for the desk."],
    });
  }

  if (record.need !== "decision") {
    return yield* new Incomplete({
      record,
      missing: [
        "Only unguarded decisions can be edited. Leave a note for the desk.",
      ],
    });
  }

  const draft =
    "editMessageId" in command
      ? yield* restoreEdit(record, command.editMessageId)
      : yield* applyEdit(record, effective, command);

  const next = yield* composeBody(draft, record);
  const before = snapshot(record);
  const after = snapshot(next);

  if (sameSnapshot(before, after)) {
    return yield* new Incomplete({
      record,
      missing: ["Change at least one field on this card."],
    });
  }

  return [
    ...events,
    new DecisionTriaged({
      body: {
        ...next,
        cardRevision: record.cardRevision + 1,
        reversible:
          record.title === next.title &&
          ("patch" in command || record.contentDigest === next.contentDigest)
            ? record.reversible
            : undefined,
      },
      personEdit: {
        at: now,
        note,
        saidInChat,
        before,
        after,
        takesBack:
          "editMessageId" in command ? command.editMessageId : undefined,
      },
      triagedAt: now,
      write,
    }),
  ];
});
