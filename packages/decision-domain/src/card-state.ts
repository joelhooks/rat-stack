import * as Match from "effect/Match";
import * as Schema from "effect/Schema";

import type { AnswerReleased } from "./answer-released.event.ts";
import type { DecisionAnnotated } from "./decision-annotated.event.ts";
import type { DecisionAnswered } from "./decision-answered.event.ts";
import type { DecisionClosed } from "./decision-closed.event.ts";
import type { DecisionNoted } from "./decision-noted.event.ts";
import type { DecisionOpened } from "./decision-opened.event.ts";
import type { DecisionProposed } from "./decision-proposed.event.ts";
import type { DecisionRetiered } from "./decision-retiered.event.ts";
import type { DecisionSnoozed } from "./decision-snoozed.event.ts";
import type { DecisionTriaged } from "./decision-triaged.event.ts";
import type { DecisionUndone } from "./decision-undone.event.ts";
import type { DecisionWoken } from "./decision-woken.event.ts";
import type { InvestigationStarted } from "./investigation-started.event.ts";
import type { ProgressReported } from "./progress-reported.event.ts";
import type { SideChatTied } from "./side-chat-tied.event.ts";
import type { SnoozeExpired } from "./snooze-expired.event.ts";
import {
  deskWaitMs,
  CardRecord,
  Revision,
  RuledAnswer,
  WriteReceipt,
} from "./values.ts";
import type { CardBody, CardStanding } from "./values.ts";

export type DecisionCardEvent =
  | AnswerReleased
  | DecisionAnnotated
  | DecisionAnswered
  | DecisionClosed
  | DecisionNoted
  | DecisionOpened
  | DecisionProposed
  | DecisionRetiered
  | DecisionSnoozed
  | DecisionTriaged
  | DecisionUndone
  | DecisionWoken
  | SideChatTied
  | InvestigationStarted
  | ProgressReported
  | SnoozeExpired;

export const DecisionCardState = Schema.Struct({
  record: Schema.NullOr(CardRecord),
  submissions: Schema.Array(RuledAnswer),
  writes: Schema.Array(WriteReceipt),
  answerableFrom: Revision.annotate({
    description:
      "The revision the current question opened at. An undo raises it, so an answer written before the undo no longer fits.",
  }),
});

export type CardStateValue = typeof DecisionCardState.Type;

export type Card = typeof CardRecord.Type;

export const emptyCard: CardStateValue = {
  record: null,
  submissions: [],
  writes: [],
  answerableFrom: 0,
};

interface CardKey {
  readonly id: Card["id"];
}

type Write = typeof WriteReceipt.Type | undefined;

const remember = (state: CardStateValue, write: Write) =>
  write === undefined ? state.writes : [...state.writes, write];

const change = (
  state: CardStateValue,
  edit: (record: Card) => Partial<Card>,
  write?: Write
): CardStateValue =>
  state.record === null
    ? state
    : {
        ...state,
        record: { ...state.record, ...edit(state.record) },
        writes: remember(state, write),
      };

const standingOf = (record: Card): typeof CardStanding.Type => ({
  id: record.id,
  state: record.state,
  lifecycle: record.lifecycle,
  personBucketPin: record.personBucketPin,
  snoozedUntil: record.snoozedUntil,
  snoozeReason: record.snoozeReason,
  notes: record.notes,
  personEdits: record.personEdits,
  personNotes: record.personNotes,
  withDesk: record.withDesk,
  receipts: record.receipts,
  answer: record.answer,
  releasedAt: record.releasedAt,
  progress: record.progress,
  closing: record.closing,
  contentChangedAt: record.contentChangedAt,
  createdAt: record.createdAt,
  openedAt: record.openedAt,
  updatedAt: record.updatedAt,
});

export const bodyOf = (record: Card): typeof CardBody.Type => ({
  title: record.title,
  statusSummary: record.statusSummary,
  facts: record.facts,
  why: record.why,
  autoExpandContext: record.autoExpandContext,
  choices: record.choices,
  suggest: record.suggest,
  rows: record.rows,
  guard: record.guard,
  threadRef: record.threadRef,
  reversible: record.reversible,
  sideChatRef: record.sideChatRef,
  bucket: record.bucket,
  need: record.need,
  ownerDesk: record.ownerDesk,
  undoForMs: record.undoForMs,
  cardRevision: record.cardRevision,
  contentDigest: record.contentDigest,
  choicesHash: record.choicesHash,
  specificsHash: record.specificsHash,
});

const deskResponse = (
  { withDesk, personNotes, snoozedUntil, snoozeReason }: Card,
  answeredAt: number
): Partial<Card> =>
  withDesk === undefined
    ? { state: "open", snoozedUntil: undefined, snoozeReason: undefined }
    : {
        ...(snoozedUntil !== undefined && snoozedUntil > withDesk.until
          ? { state: "snoozed", snoozedUntil, snoozeReason }
          : {
              state: "open",
              snoozedUntil: undefined,
              snoozeReason: undefined,
            }),
        withDesk: undefined,
        personNotes: personNotes?.map((note) =>
          note.answeredAt === undefined ? { ...note, answeredAt } : note
        ),
      };

const freshStanding = (
  id: Card["id"],
  createdAt: number
): typeof CardStanding.Type => ({
  id,
  state: "proposed",
  lifecycle: "open",
  personBucketPin: false,
  notes: [],
  receipts: [],
  createdAt,
  updatedAt: createdAt,
});

const recommendationsChanged = (before: Card, after: typeof CardBody.Type) =>
  before.rows?.some(
    (row, index) => row.suggest !== after.rows?.[index]?.suggest
  ) === true;

const changedForChat = (before: Card, after: typeof CardBody.Type) =>
  before.contentDigest !== after.contentDigest ||
  before.guard?.class !== after.guard?.class ||
  before.specificsHash !== after.specificsHash ||
  before.reversible?.value !== after.reversible?.value ||
  before.reversible?.why !== after.reversible?.why ||
  before.why !== after.why ||
  before.statusSummary !== after.statusSummary ||
  before.suggest !== after.suggest ||
  recommendationsChanged(before, after) ||
  before.facts?.length !== after.facts?.length ||
  before.facts?.some(
    ({ k, v }, index) =>
      k !== after.facts?.[index]?.k || v !== after.facts?.[index]?.v
  ) === true;

export const evolveCard = {
  DecisionProposed: (
    state: CardStateValue,
    event: DecisionProposed,
    { id }: CardKey
  ): CardStateValue => ({
    ...state,
    record: { ...freshStanding(id, event.proposedAt), ...event.body },
    writes: remember(state, event.write),
  }),
  DecisionOpened: (
    state: CardStateValue,
    event: DecisionOpened,
    { id }: CardKey
  ): CardStateValue => ({
    ...state,
    record: {
      ...(state.record === null
        ? freshStanding(id, event.openedAt)
        : standingOf(state.record)),
      state: "open",
      openedAt: event.openedAt,
      contentChangedAt: event.openedAt,
      updatedAt: event.openedAt,
      ...event.body,
    },
    writes: remember(state, event.write),
  }),
  DecisionTriaged: (
    state: CardStateValue,
    event: DecisionTriaged
  ): CardStateValue =>
    state.record === null
      ? state
      : {
          ...state,
          answerableFrom:
            event.personEdit === undefined
              ? state.answerableFrom
              : event.body.cardRevision,
          record: {
            ...standingOf(state.record),
            personEdits:
              event.personEdit === undefined
                ? state.record.personEdits
                : [...(state.record.personEdits ?? []), event.personEdit],
            ...(event.answersDeskWait === true
              ? deskResponse(state.record, event.triagedAt)
              : undefined),
            contentChangedAt:
              event.personEdit !== undefined ||
              changedForChat(state.record, event.body)
                ? event.triagedAt
                : state.record.contentChangedAt,
            updatedAt: event.triagedAt,
            ...event.body,
          },
          writes: remember(state, event.write),
        },
  DecisionNoted: (
    state: CardStateValue,
    { note, write }: DecisionNoted
  ): CardStateValue =>
    change(
      state,
      ({ personNotes, snoozedUntil }) => ({
        personNotes: [...(personNotes ?? []), note],
        withDesk:
          snoozedUntil === undefined
            ? undefined
            : { noteId: note.noteId, until: note.at + deskWaitMs },
        updatedAt: note.at,
      }),
      write
    ),
  DecisionAnnotated: (
    state: CardStateValue,
    event: DecisionAnnotated
  ): CardStateValue =>
    change(
      state,
      ({ notes }) => ({
        notes: [...notes, event.note],
        updatedAt: event.note.at,
      }),
      event.write
    ),
  DecisionAnswered: (
    state: CardStateValue,
    { _tag: _ignoredTag, ...answer }: DecisionAnswered
  ): CardStateValue => ({
    ...change(state, ({ receipts }) => ({
      state: "answered",
      withDesk: undefined,
      lifecycle: "submitted",
      snoozedUntil: undefined,
      snoozeReason: undefined,
      answer,
      releasedAt: undefined,
      progress: undefined,
      receipts: [
        ...receipts,
        {
          submissionKey: answer.submissionKey,
          receiptId: answer.provenance.receiptId,
          submittedAt: answer.submittedAt,
          executableAt: answer.executableAt,
        },
      ],
      updatedAt: answer.submittedAt,
    })),
    submissions: [...state.submissions, answer],
  }),
  DecisionUndone: (
    state: CardStateValue,
    event: DecisionUndone
  ): CardStateValue => ({
    ...change(state, ({ receipts }) => ({
      state: "open",
      lifecycle: "undone",
      answer: undefined,
      progress: undefined,
      cardRevision: event.cardRevision,
      receipts: receipts.map((receipt) =>
        receipt.submissionKey === event.submissionKey
          ? { ...receipt, undoneAt: event.undoneAt }
          : receipt
      ),
      updatedAt: event.undoneAt,
    })),
    answerableFrom: event.cardRevision,
  }),
  DecisionSnoozed: (
    state: CardStateValue,
    event: DecisionSnoozed
  ): CardStateValue =>
    change(state, () => ({
      state: "snoozed",
      snoozedUntil: event.snoozedUntil,
      snoozeReason: "later",
      withDesk: undefined,
      updatedAt: event.snoozedAt,
    })),
  SideChatTied: (
    state: CardStateValue,
    { sideChatRef }: SideChatTied
  ): CardStateValue => change(state, () => ({ sideChatRef })),
  InvestigationStarted: (
    state: CardStateValue,
    event: InvestigationStarted
  ): CardStateValue =>
    change(state, () => ({
      state: "snoozed",
      snoozedUntil: event.snoozedUntil,
      snoozeReason: "investigating",
      withDesk: undefined,
      sideChatRef: event.sideChatRef,
      updatedAt: event.startedAt,
    })),
  DecisionWoken: (
    state: CardStateValue,
    event: DecisionWoken
  ): CardStateValue =>
    change(
      state,
      (record) => ({
        ...deskResponse(record, event.wokenAt),
        updatedAt: event.wokenAt,
      }),
      event.write
    ),
  SnoozeExpired: (
    state: CardStateValue,
    event: SnoozeExpired
  ): CardStateValue =>
    change(state, () => ({
      state: "open",
      snoozedUntil: undefined,
      snoozeReason: undefined,
      updatedAt: event.expiredAt,
      withDesk: undefined,
    })),
  DecisionRetiered: (
    state: CardStateValue,
    event: DecisionRetiered
  ): CardStateValue =>
    change(state, () => ({
      bucket: event.bucket,
      personBucketPin: true,
      updatedAt: event.retieredAt,
    })),
  ProgressReported: (
    state: CardStateValue,
    event: ProgressReported
  ): CardStateValue =>
    change(
      state,
      () => ({
        lifecycle: event.progress.stage,
        progress: event.progress,
        updatedAt: event.reportedAt,
      }),
      event.write
    ),
  DecisionClosed: (
    state: CardStateValue,
    event: DecisionClosed
  ): CardStateValue =>
    change(
      state,
      (record) => ({
        ...(event.closing.withdrawn === true
          ? { withDesk: undefined }
          : deskResponse(record, event.closing.closedAt)),
        state: "closed",
        snoozedUntil: undefined,
        snoozeReason: undefined,
        closing: event.closing,
        updatedAt: event.closing.closedAt,
      }),
      event.write
    ),
  AnswerReleased: (
    state: CardStateValue,
    event: AnswerReleased
  ): CardStateValue =>
    change(state, () => ({
      releasedAt: event.releasedAt,
      updatedAt: event.releasedAt,
    })),
};

export const foldCard = (
  state: CardStateValue,
  event: DecisionCardEvent,
  key: CardKey
): CardStateValue =>
  Match.valueTags(event, {
    DecisionProposed: (proposed) =>
      evolveCard.DecisionProposed(state, proposed, key),
    DecisionOpened: (opened) => evolveCard.DecisionOpened(state, opened, key),
    DecisionTriaged: (triaged) => evolveCard.DecisionTriaged(state, triaged),
    DecisionNoted: (noted) => evolveCard.DecisionNoted(state, noted),
    DecisionAnnotated: (annotated) =>
      evolveCard.DecisionAnnotated(state, annotated),
    DecisionAnswered: (answered) =>
      evolveCard.DecisionAnswered(state, answered),
    DecisionUndone: (undone) => evolveCard.DecisionUndone(state, undone),
    DecisionSnoozed: (snoozed) => evolveCard.DecisionSnoozed(state, snoozed),
    SideChatTied: (tied) => evolveCard.SideChatTied(state, tied),
    InvestigationStarted: (started) =>
      evolveCard.InvestigationStarted(state, started),
    DecisionWoken: (woken) => evolveCard.DecisionWoken(state, woken),
    SnoozeExpired: (expired) => evolveCard.SnoozeExpired(state, expired),
    DecisionRetiered: (retiered) =>
      evolveCard.DecisionRetiered(state, retiered),
    ProgressReported: (reported) =>
      evolveCard.ProgressReported(state, reported),
    DecisionClosed: (closed) => evolveCard.DecisionClosed(state, closed),
    AnswerReleased: (released) => evolveCard.AnswerReleased(state, released),
  });
