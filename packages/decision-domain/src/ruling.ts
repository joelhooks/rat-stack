import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { AlreadyClosed } from "./already-closed.rejection.ts";
import type { Card, CardStateValue } from "./card-state.ts";
import { ChoicesChanged } from "./choices-changed.rejection.ts";
import type { DecisionActor } from "./decision-actor.context.ts";
import { DecisionAnswered } from "./decision-answered.event.ts";
import { GuardRequired } from "./guard-required.rejection.ts";
import { Incomplete } from "./incomplete.rejection.ts";
import { messageUsed, prepareTie } from "./person-edit.ts";
import { SpecificsChanged } from "./specifics-changed.rejection.ts";
import { SubmissionConflict } from "./submission-conflict.rejection.ts";
import { choiceKey, PersonTap } from "./values.ts";
import type {
  AnswerInput,
  Choice,
  RuledAnswer,
  SideChatRef,
} from "./values.ts";

type Answer = Schema.Schema.Type<typeof AnswerInput>;

type Provenance = typeof PersonTap.Type;

type Codes = Readonly<Record<string, string>>;

interface Axis {
  readonly key: string;
  readonly options: readonly (typeof Choice.Type)[];
}

const pick = ({ key, options }: Axis, codes: Codes) =>
  Option.fromUndefinedOr(codes[key]).pipe(
    Option.flatMap((code) =>
      Option.fromUndefinedOr(options.find(({ value }) => value === code))
    )
  );

const problems = (field: string, axes: readonly Axis[], codes: Codes) => [
  ...axes.flatMap((axis) =>
    Option.isNone(pick(axis, codes)) ? [`${field}.${axis.key}`] : []
  ),
  ...Object.keys(codes).flatMap((key) =>
    axes.some((axis) => axis.key === key) ? [] : [`${field}.${key}`]
  ),
];

const render = (axes: readonly Axis[], codes: Codes) =>
  Object.fromEntries(
    axes.flatMap((axis) =>
      Option.match(pick(axis, codes), {
        onNone: () => [],
        onSome: (choice) => [[axis.key, choice] as const],
      })
    )
  );

const codesOf = (rendered: (typeof RuledAnswer.Type)["values"]): Codes =>
  Object.fromEntries(
    Object.entries(rendered).map(([key, { value }]) => [key, value])
  );

const sameCodes = Schema.toEquivalence(
  Schema.Record(Schema.String, Schema.String)
);

const sameProvenance = Schema.toEquivalence(PersonTap);

const isSameSubmission = (
  prior: typeof RuledAnswer.Type,
  answer: Answer,
  provenance: Provenance
) =>
  sameCodes(codesOf(prior.values), answer.values) &&
  sameCodes(codesOf(prior.rows ?? {}), answer.rows ?? {}) &&
  prior.note === answer.note &&
  prior.guardSeen === answer.guardSeen &&
  prior.contentDigest === answer.contentDigest &&
  sameProvenance(prior.provenance, provenance);

const checkSeen = Effect.fnUntraced(function* checkSeen(
  record: Card,
  answer: Answer
) {
  if (record.guard !== undefined && answer.guardSeen === undefined) {
    return yield* new GuardRequired({ record });
  }

  if (record.specificsHash !== answer.guardSeen) {
    return yield* new SpecificsChanged({ record });
  }

  if (record.contentDigest !== answer.contentDigest) {
    return yield* new ChoicesChanged({ record });
  }

  return yield* Effect.void;
});

const checkChat = Effect.fnUntraced(function* checkChat(
  state: CardStateValue,
  record: Card,
  answer: Answer,
  provenance: Provenance,
  tieSideChat: typeof SideChatRef.Type | undefined,
  submittedAt: number,
  actor: typeof DecisionActor.cases.Person.Type
) {
  const { surface, saidInChat } = provenance;

  const { effective, events } = yield* prepareTie(
    record,
    provenance,
    tieSideChat,
    submittedAt,
    actor
  );

  if (
    state.submissions.some(
      ({ submissionKey }) => submissionKey === answer.submissionKey
    )
  ) {
    return yield* new SubmissionConflict({ record });
  }

  if (surface === "side-chat" && actor.sideChatAnswers !== true) {
    return yield* new Incomplete({
      missing: ["Chat answers are off. Tap the card to answer."],
      record,
    });
  }

  if (surface === "side-chat") {
    if (
      record.need !== "decision" ||
      record.guard !== undefined ||
      record.reversible?.value !== true
    ) {
      return yield* new Incomplete({
        missing: ["This card needs a tap. Open the card to answer."],
        record,
      });
    }

    if (
      saidInChat === undefined ||
      saidInChat.threadId !== effective.sideChatRef?.threadId ||
      (answer.note?.trim() ?? "") === ""
    ) {
      return yield* new Incomplete({
        missing: [
          "Provide saidInChat from this card's thread and the person's words in note.",
        ],
        record,
      });
    }

    if (messageUsed(state, saidInChat.messageId)) {
      return yield* new SubmissionConflict({ record });
    }
  } else if (saidInChat !== undefined) {
    return yield* new Incomplete({
      missing: ["Use saidInChat only on the side-chat surface."],
      record,
    });
  }

  return events;
});

export const rule = Effect.fn("DecisionDomain.rule")(function* rule(
  state: CardStateValue,
  record: Card,
  answer: Answer,
  provenance: Provenance,
  submittedAt: number,
  actor: typeof DecisionActor.cases.Person.Type,
  tieSideChat?: typeof SideChatRef.Type
) {
  const chat = provenance.surface === "side-chat";

  const prior = state.submissions.find(
    ({ submissionKey }) => submissionKey === answer.submissionKey
  );

  if (prior !== undefined && isSameSubmission(prior, answer, provenance)) {
    return [];
  }

  const events = yield* checkChat(
    state,
    record,
    answer,
    provenance,
    tieSideChat,
    submittedAt,
    actor
  );

  if (record.state === "answered" || record.state === "closed") {
    return yield* new AlreadyClosed({ record });
  }

  if (
    answer.cardRevision < state.answerableFrom ||
    answer.cardRevision > record.cardRevision
  ) {
    return yield* new SubmissionConflict({ record });
  }

  yield* checkSeen(record, answer);

  const axes = [{ key: choiceKey, options: record.choices }];
  const rows = record.rows ?? [];
  const rowCodes = answer.rows ?? {};

  const [first, ...rest] = [
    ...problems("values", axes, answer.values),
    ...problems("rows", rows, rowCodes),
  ];

  if (first !== undefined) {
    return yield* new Incomplete({ missing: [first, ...rest], record });
  }

  return [
    ...events,
    new DecisionAnswered({
      personEdits: record.personEdits,
      values: render(axes, answer.values),
      rows: record.rows === undefined ? undefined : render(rows, rowCodes),
      note: answer.note,
      guardSeen: answer.guardSeen,
      contentDigest: record.contentDigest,
      provenance,
      submissionKey: answer.submissionKey,
      submittedAt,
      executableAt:
        submittedAt +
        (chat ? Math.max(60_000, record.undoForMs) : record.undoForMs),
      cardId: record.id,
      cardRevision: record.cardRevision,
      answeredBy: actor.personId,
    }),
  ];
});
