import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { AlreadyClosed } from "./already-closed.rejection.ts";
import { AnnotateDecision } from "./annotate-decision.command.ts";
import { AnswerReleased } from "./answer-released.event.ts";
import { authorize, deskOf, visibleRecord } from "./authority.ts";
import type { DecisionAction } from "./authority.ts";
import { applyPatch, composeBody } from "./card-body.ts";
import {
  bodyOf,
  DecisionCardState,
  emptyCard,
  evolveCard,
} from "./card-state.ts";
import type { Card, CardStateValue } from "./card-state.ts";
import { CloseDecision } from "./close-decision.command.ts";
import { DecisionActor } from "./decision-actor.context.ts";
import { DecisionAnnotated } from "./decision-annotated.event.ts";
import { DecisionClosed } from "./decision-closed.event.ts";
import { DecisionNoted } from "./decision-noted.event.ts";
import { DecisionOpened } from "./decision-opened.event.ts";
import { DecisionProposed } from "./decision-proposed.event.ts";
import { DecisionRetiered } from "./decision-retiered.event.ts";
import { DecisionSnoozed } from "./decision-snoozed.event.ts";
import { DecisionTriaged } from "./decision-triaged.event.ts";
import { DecisionUndone } from "./decision-undone.event.ts";
import { DecisionWoken } from "./decision-woken.event.ts";
import { sha256Hex } from "./digest.ts";
import { EditDecision } from "./edit-decision.command.ts";
import { ExpireSnooze } from "./expire-snooze.command.ts";
import { Incomplete } from "./incomplete.rejection.ts";
import { InvestigationStarted } from "./investigation-started.event.ts";
import { NotFound } from "./not-found.rejection.ts";
import { NoteDecision } from "./note-decision.command.ts";
import { OpenDecision } from "./open-decision.command.ts";
import { editDecision, prepareTie, requireChatChange } from "./person-edit.ts";
import { ProgressReported } from "./progress-reported.event.ts";
import { ProposeDecision } from "./propose-decision.command.ts";
import { ReleaseAnswer } from "./release-answer.command.ts";
import { ReportProgress } from "./report-progress.command.ts";
import { RetierDecision } from "./retier-decision.command.ts";
import { rule } from "./ruling.ts";
import { SleepForInvestigation } from "./sleep-for-investigation.command.ts";
import { SnoozeDecision } from "./snooze-decision.command.ts";
import { SnoozeExpired } from "./snooze-expired.event.ts";
import { SubmissionConflict } from "./submission-conflict.rejection.ts";
import { SubmitDecision } from "./submit-decision.command.ts";
import { TakeBackEdit } from "./take-back-edit.command.ts";
import { TriageDecision } from "./triage-decision.command.ts";
import { Unauthorized } from "./unauthorized.rejection.ts";
import { UndoDecision } from "./undo-decision.command.ts";
import { UndoTooLate } from "./undo-too-late.rejection.ts";
import {
  DecisionId,
  defaultInvestigationMs,
  deskWaitMs,
  NoteAuthor,
} from "./values.ts";
import { WakeDecision } from "./wake-decision.command.ts";
import { checkWrite } from "./write-key.ts";

interface Context {
  readonly id: typeof DecisionId.Type;
  readonly now: DateTime.Utc;
}

const isTriaged = Schema.is(DecisionTriaged);

const at = ({ now }: Context) => DateTime.toEpochMillis(now);

const seenCard = Effect.fnUntraced(function* seenCard(
  action: DecisionAction,
  { record }: CardStateValue,
  { id }: Context
) {
  const actor = yield* authorize(action, record);
  const seen = visibleRecord(actor, record);

  return seen === null
    ? yield* new NotFound({ id, record: null })
    : { actor, record: seen };
});

const unanswered = Effect.fnUntraced(function* unanswered(record: Card) {
  return record.state === "answered" || record.state === "closed"
    ? yield* new AlreadyClosed({ record })
    : record;
});

const sameBody = (left: Card, right: ReturnType<typeof bodyOf>) =>
  JSON.stringify(bodyOf(left)) === JSON.stringify(right);

const ProposeDecisionRule = Effect.fn("DecisionCard.propose")(function* propose(
  state: CardStateValue,
  command: ProposeDecision,
  context: Context
) {
  const { record } = state;
  const actor = yield* authorize("ProposeDecision", record);

  const { outcome, write } = yield* checkWrite(
    state.writes,
    command._tag,
    command.idempotencyKey,
    JSON.stringify(command)
  );

  if (outcome === "replayed") {
    return [];
  }

  const ownerDesk = Option.getOrElse(deskOf(actor), () => "");

  const body = yield* composeBody(
    { ...command.card, ownerDesk, reversible: undefined },
    record
  );

  if (record === null) {
    return [new DecisionProposed({ body, proposedAt: at(context), write })];
  }

  return outcome === "new" &&
    record.state === "proposed" &&
    sameBody(record, body)
    ? []
    : yield* new SubmissionConflict({ record });
});

const OpenDecisionRule = Effect.fn("DecisionCard.open")(function* open(
  state: CardStateValue,
  command: OpenDecision,
  context: Context
) {
  const { record } = state;
  yield* authorize("OpenDecision", record);

  const { outcome, write } = yield* checkWrite(
    state.writes,
    command._tag,
    command.idempotencyKey,
    JSON.stringify(command)
  );

  if (outcome === "replayed") {
    return [];
  }

  if (outcome === "conflict") {
    return yield* new SubmissionConflict({ record });
  }

  const draft = command.card ?? (record === null ? undefined : bodyOf(record));

  if (draft === undefined) {
    return yield* new NotFound({ id: context.id, record });
  }

  const body = yield* composeBody(
    { ...draft, bucket: command.bucket ?? draft.bucket },
    record
  );

  if (record !== null) {
    yield* unanswered(record);

    if (record.state !== "proposed") {
      return record.state === "open" && sameBody(record, body)
        ? []
        : yield* new SubmissionConflict({ record });
    }
  }

  return [new DecisionOpened({ body, openedAt: at(context), write })];
});

const TriageDecisionRule = Effect.fn("DecisionCard.triage")(function* triage(
  state: CardStateValue,
  command: TriageDecision,
  context: Context
) {
  const { record } = yield* seenCard("TriageDecision", state, context);

  const { outcome, write } = yield* checkWrite(
    state.writes,
    command._tag,
    command.idempotencyKey,
    JSON.stringify(command)
  );

  if (outcome === "replayed") {
    return [];
  }

  if (
    outcome === "conflict" ||
    (command.personEditsSeen !== undefined &&
      (record.personEdits?.length ?? 0) > command.personEditsSeen)
  ) {
    return yield* new SubmissionConflict({ record });
  }

  yield* unanswered(record);

  const { patch } = command;
  const placedByPerson = record.personBucketPin || record.state === "snoozed";
  const wanted = patch.bucket ?? record.bucket;
  const isHeld = placedByPerson && wanted !== record.bucket;

  const candidate = yield* composeBody(
    applyPatch(record, patch, isHeld ? record.bucket : wanted),
    record
  );

  const newQuestion =
    candidate.contentDigest !== record.contentDigest ||
    candidate.guard?.class !== record.guard?.class;

  const body =
    newQuestion && patch.reversible === undefined
      ? { ...candidate, reversible: undefined }
      : candidate;

  return !isHeld && sameBody(record, body)
    ? []
    : [
        new DecisionTriaged({
          body,
          heldBucket: isHeld ? wanted : undefined,
          answersDeskWait:
            record.withDesk !== undefined &&
            !sameBody(record, {
              ...body,
              bucket: record.bucket,
              reversible: record.reversible,
            }),
          triagedAt: at(context),
          write,
        }),
      ];
});

const authorOf = DecisionActor.match({
  Desk: () => Option.none<typeof NoteAuthor.Type>(),
  Switchboard: () => Option.some(NoteAuthor.cases.Switchboard.make({})),
  SideChatAgent: ({ threadId }) =>
    Option.some(NoteAuthor.cases.SideChatAgent.make({ threadId })),
  Person: () => Option.none<typeof NoteAuthor.Type>(),
});

const noteAuthor = Effect.fnUntraced(function* noteAuthor(
  action: DecisionAction,
  actor: typeof DecisionActor.Type,
  record: Card
) {
  const author = authorOf(actor);

  return Option.isSome(author)
    ? author.value
    : yield* new Unauthorized({ action, reason: "principal", record });
});

const EditDecisionRule = Effect.fn("DecisionCard.edit")(function* edit(
  state: CardStateValue,
  command: EditDecision | TakeBackEdit,
  context: Context
) {
  const { record, actor } = yield* seenCard(command._tag, state, context);

  return yield* editDecision(actor, state, record, command, at(context));
});

const NoteDecisionRule = Effect.fn("DecisionCard.note")(function* note(
  state: CardStateValue,
  command: NoteDecision,
  context: Context
) {
  const { record, actor } = yield* seenCard("NoteDecision", state, context);

  const { body, cardRevision, idempotencyKey, provenance, tieSideChat } =
    command;

  if (tieSideChat !== undefined && command.close !== true) {
    return yield* new Incomplete({
      record,
      missing: ["Use tieSideChat on a note only with close: true."],
    });
  }

  const { outcome, write } = yield* checkWrite(
    state.writes,
    command._tag,
    idempotencyKey,
    command.close === true ? JSON.stringify(command) : JSON.stringify(body)
  );

  if (outcome === "replayed") {
    return [];
  }

  if (record.state === "closed" && tieSideChat === undefined) {
    return yield* new AlreadyClosed({ record });
  }

  if (outcome === "conflict" || write === undefined) {
    yield* prepareTie(record, provenance, tieSideChat, at(context));

    return yield* new SubmissionConflict({ record });
  }

  const noteId = yield* sha256Hex(JSON.stringify([context.id, idempotencyKey]));
  const now = at(context);

  if (command.close === true) {
    const { events, saidInChat } = yield* requireChatChange(
      "sideChatClose",
      actor,
      state,
      record,
      provenance,
      body,
      tieSideChat,
      now
    );

    if (
      cardRevision !== record.cardRevision ||
      command.contentChangedAt !== record.contentChangedAt
    ) {
      return yield* new SubmissionConflict({ record });
    }

    return [
      ...events,
      new DecisionNoted({
        note: {
          noteId,
          at: now,
          body,
          cardRevision,
          receiptId: provenance.receiptId,
          saidInChat,
          withdrawn: true,
          withdrawalNotice:
            "Closed without approval. Nothing may be sent, paid or signed.",
        },
        write,
      }),
      new DecisionClosed({
        closing: {
          closedAt: now,
          reason: "covered",
          withdrawn: true,
          quote: body,
        },
      }),
    ];
  }

  const noted = new DecisionNoted({
    note: {
      noteId,
      at: now,
      body,
      cardRevision,
      receiptId: provenance.receiptId,
    },
    write,
  });

  const personalLater =
    record.snoozeReason === "later" ? (record.snoozedUntil ?? 0) : 0;

  return record.state === "answered"
    ? [noted]
    : [
        new DecisionSnoozed({
          snoozedAt: now,
          snoozedUntil: Math.max(now + deskWaitMs, personalLater),
        }),
        noted,
      ];
});

const isInvestigating = ({ snoozeReason, state }: Card) =>
  state === "snoozed" && snoozeReason === "investigating";

const isSwitchboard = Schema.is(NoteAuthor.cases.Switchboard);

const canWake = (record: Card, author: typeof NoteAuthor.Type) =>
  isInvestigating(record) ||
  (record.withDesk !== undefined && isSwitchboard(author));

const AnnotateDecisionRule = Effect.fn("DecisionCard.annotate")(
  function* annotate(
    state: CardStateValue,
    command: AnnotateDecision,
    context: Context
  ) {
    const { actor, record } = yield* seenCard(
      "AnnotateDecision",
      state,
      context
    );

    const { outcome, write } = yield* checkWrite(
      state.writes,
      command._tag,
      command.idempotencyKey,
      JSON.stringify(command)
    );

    if (outcome === "conflict") {
      return yield* new SubmissionConflict({ record });
    }

    if (outcome === "replayed") {
      return [];
    }

    const author = yield* noteAuthor("AnnotateDecision", actor, record);

    const annotated = new DecisionAnnotated({
      note: { at: at(context), author, body: command.body },
      write,
    });

    return command.wake === true && canWake(record, author)
      ? [
          annotated,
          new DecisionWoken({ wokenAt: at(context), wokenBy: author }),
        ]
      : [annotated];
  }
);

const WakeDecisionRule = Effect.fn("DecisionCard.wake")(function* wake(
  state: CardStateValue,
  command: WakeDecision,
  context: Context
) {
  const { actor, record } = yield* seenCard("WakeDecision", state, context);

  const { outcome, write } = yield* checkWrite(
    state.writes,
    command._tag,
    command.idempotencyKey,
    JSON.stringify(command)
  );

  if (outcome === "replayed") {
    return [];
  }

  yield* unanswered(record);

  if (
    outcome === "conflict" ||
    (record.state !== "open" &&
      !isInvestigating(record) &&
      record.withDesk === undefined)
  ) {
    return yield* new SubmissionConflict({ record });
  }

  const { summary } = command;
  const author = yield* noteAuthor("WakeDecision", actor, record);
  const now = at(context);

  const notes =
    summary === undefined
      ? []
      : [
          new DecisionAnnotated({
            note: { at: now, author, body: summary },
            write,
          }),
        ];

  return canWake(record, author)
    ? [
        ...notes,
        new DecisionWoken({
          wokenAt: now,
          wokenBy: author,
          write: summary === undefined ? write : undefined,
        }),
      ]
    : notes;
});

const personIdOf = DecisionActor.match({
  Desk: () => Option.none<string>(),
  Switchboard: () => Option.none<string>(),
  SideChatAgent: () => Option.none<string>(),
  Person: ({ personId }) => Option.some(personId),
});

const SubmitDecisionRule = Effect.fn("DecisionCard.submit")(function* submit(
  state: CardStateValue,
  { provenance, tieSideChat, ...answer }: SubmitDecision,
  context: Context
) {
  const { actor, record } = yield* seenCard("SubmitDecision", state, context);
  const personId = personIdOf(actor);

  if (Option.isNone(personId)) {
    return yield* new Unauthorized({
      action: "SubmitDecision",
      reason: "principal",
      record,
    });
  }

  return yield* rule(
    state,
    record,
    answer,
    provenance,
    at(context),
    personId.value,
    DecisionActor.guards.Person(actor) && actor.sideChatAnswers === true,
    tieSideChat
  );
});

const UndoDecisionRule = Effect.fn("DecisionCard.undo")(function* undo(
  state: CardStateValue,
  { submissionKey }: UndoDecision,
  context: Context
) {
  const { record } = yield* seenCard("UndoDecision", state, context);

  const receipt = record.receipts.find(
    (entry) => entry.submissionKey === submissionKey
  );

  if (receipt === undefined) {
    return yield* new SubmissionConflict({ record });
  }

  if (receipt.undoneAt !== undefined) {
    return [];
  }

  if (record.state === "closed") {
    return yield* new AlreadyClosed({ record });
  }

  const undoneAt = at(context);

  return undoneAt >= receipt.executableAt
    ? yield* new UndoTooLate({ record })
    : [
        new DecisionUndone({
          submissionKey,
          cardRevision: record.cardRevision + 1,
          undoneAt,
        }),
      ];
});

const SnoozeDecisionRule = Effect.fn("DecisionCard.snooze")(function* snooze(
  state: CardStateValue,
  { snoozedUntil }: SnoozeDecision,
  context: Context
) {
  const { record } = yield* seenCard("SnoozeDecision", state, context);
  yield* unanswered(record);
  const snoozedAt = at(context);

  if (snoozedUntil <= snoozedAt) {
    return yield* new Incomplete({
      missing: ["snoozedUntil: a time in the future"],
      record,
    });
  }

  return record.snoozedUntil === snoozedUntil &&
    !isInvestigating(record) &&
    record.withDesk === undefined
    ? []
    : [new DecisionSnoozed({ snoozedUntil, snoozedAt })];
});

const SleepForInvestigationRule = Effect.fn(
  "DecisionCard.sleepForInvestigation"
)(function* sleepForInvestigation(
  state: CardStateValue,
  { sideChatRef, wakeBy }: SleepForInvestigation,
  context: Context
) {
  const { record } = yield* seenCard("SleepForInvestigation", state, context);
  yield* unanswered(record);
  const startedAt = at(context);
  const snoozedUntil = wakeBy ?? startedAt + defaultInvestigationMs;

  if (snoozedUntil <= startedAt) {
    return yield* new Incomplete({
      missing: ["wakeBy: a time in the future"],
      record,
    });
  }

  return [new InvestigationStarted({ sideChatRef, snoozedUntil, startedAt })];
});

const RetierDecisionRule = Effect.fn("DecisionCard.retier")(function* retier(
  state: CardStateValue,
  { bucket }: RetierDecision,
  context: Context
) {
  const { record } = yield* seenCard("RetierDecision", state, context);
  yield* unanswered(record);

  return record.personBucketPin && record.bucket === bucket
    ? []
    : [new DecisionRetiered({ bucket, retieredAt: at(context) })];
});

const ReportProgressRule = Effect.fn("DecisionCard.reportProgress")(
  function* reportProgress(
    state: CardStateValue,
    command: ReportProgress,
    context: Context
  ) {
    const { record } = yield* seenCard("ReportProgress", state, context);

    const { outcome, write } = yield* checkWrite(
      state.writes,
      command._tag,
      command.idempotencyKey,
      JSON.stringify(command)
    );

    if (outcome === "replayed") {
      return [];
    }

    const { answer } = record;

    if (
      outcome === "conflict" ||
      record.state !== "answered" ||
      answer === undefined ||
      (command.submissionKey ?? answer.submissionKey) !== answer.submissionKey
    ) {
      return yield* new SubmissionConflict({ record });
    }

    const { sequence, stage, steps } = command;
    const reportedAt = at(context);

    if (reportedAt < answer.executableAt && stage !== "queued") {
      return yield* new Unauthorized({
        action: "ReportProgress",
        reason: "undo-window-open",
        record,
      });
    }

    if (record.progress !== undefined && sequence <= record.progress.sequence) {
      return [];
    }

    return record.progress?.stage === "done"
      ? yield* new AlreadyClosed({ record })
      : [
          new ProgressReported({
            progress: { sequence, stage, steps },
            reportedAt,
            write,
          }),
        ];
  }
);

const CloseDecisionRule = Effect.fn("DecisionCard.close")(function* close(
  state: CardStateValue,
  command: CloseDecision,
  context: Context
) {
  const { record } = yield* seenCard("CloseDecision", state, context);

  const { outcome, write } = yield* checkWrite(
    state.writes,
    command._tag,
    command.idempotencyKey,
    JSON.stringify(command)
  );

  if (outcome === "conflict") {
    return yield* new SubmissionConflict({ record });
  }

  const { quote, reason } = command;
  const { closing } = record;

  if (
    outcome === "replayed" ||
    (closing?.reason === reason && closing.quote === quote)
  ) {
    return [];
  }

  yield* unanswered(record);

  return [
    new DecisionClosed({
      closing: { reason, quote, closedAt: at(context) },
      write,
    }),
  ];
});

export class DecisionCard extends Domain.Aggregate(
  "DecisionCard",
  {
    id: DecisionId,
    state: DecisionCardState,
    initial: emptyCard,
    commands: [
      ProposeDecision,
      OpenDecision,
      TriageDecision,
      AnnotateDecision,
      EditDecision,
      TakeBackEdit,
      NoteDecision,
      SubmitDecision,
      UndoDecision,
      SnoozeDecision,
      SleepForInvestigation,
      WakeDecision,
      RetierDecision,
      ReportProgress,
      CloseDecision,
      ExpireSnooze,
      ReleaseAnswer,
    ],
    decide: {
      ProposeDecision: ProposeDecisionRule,
      OpenDecision: OpenDecisionRule,
      TriageDecision: TriageDecisionRule,
      AnnotateDecision: AnnotateDecisionRule,
      EditDecision: EditDecisionRule,
      TakeBackEdit: (state, command, context) =>
        EditDecisionRule(state, command, context).pipe(
          Effect.catchTag("SideChatTaken", Effect.die),
          Effect.map((events) => events.filter(isTriaged))
        ),
      NoteDecision: NoteDecisionRule,
      SubmitDecision: SubmitDecisionRule,
      UndoDecision: UndoDecisionRule,
      SnoozeDecision: SnoozeDecisionRule,
      SleepForInvestigation: SleepForInvestigationRule,
      WakeDecision: WakeDecisionRule,
      RetierDecision: RetierDecisionRule,
      ReportProgress: ReportProgressRule,
      CloseDecision: CloseDecisionRule,
      ExpireSnooze: ({ record }, { snoozedUntil }, context) =>
        record?.snoozedUntil === snoozedUntil && at(context) >= snoozedUntil
          ? [new SnoozeExpired({ expiredAt: at(context) })]
          : [],
      ReleaseAnswer: ({ record }, { submissionKey }, context) => {
        const answer = record?.answer;

        return answer?.submissionKey === submissionKey &&
          record?.releasedAt === undefined &&
          at(context) >= answer.executableAt
          ? [
              new AnswerReleased({
                cardId: answer.cardId,
                submissionKey,
                executableAt: answer.executableAt,
                releasedAt: at(context),
              }),
            ]
          : [];
      },
    },
    evolve: evolveCard,
    reply: {
      ProposeDecision: ({ record }) => ({ record }),
      OpenDecision: ({ record }) => ({ record }),
      TriageDecision: ({ record }, events) => ({
        record,
        heldBucket: events.find(isTriaged)?.heldBucket ?? null,
      }),
      AnnotateDecision: ({ record }) => ({ record }),
      EditDecision: ({ record }) => ({ record }),
      TakeBackEdit: ({ record }) => ({ record }),
      NoteDecision: ({ record }) => ({ record }),
      SubmitDecision: ({ record }) => ({ record }),
      UndoDecision: ({ record }) => ({ record }),
      SnoozeDecision: ({ record }) => ({ record }),
      SleepForInvestigation: ({ record }) => ({ record }),
      WakeDecision: ({ record }) => ({ record }),
      RetierDecision: ({ record }) => ({ record }),
      ReportProgress: ({ record }) => ({ record }),
      CloseDecision: ({ record }) => ({ record }),
    },
  },
  {
    description:
      "One decision put to a person: who proposed it, how Switchboard shaped it, the answer that stands and how the work went.",
  }
) {}
