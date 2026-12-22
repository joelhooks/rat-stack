import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { AlreadyClosed } from "./already-closed.rejection.ts";
import type { Card, CardStateValue } from "./card-state.ts";
import { ChoicesChanged } from "./choices-changed.rejection.ts";
import { DecisionAnswered } from "./decision-answered.event.ts";
import { GuardRequired } from "./guard-required.rejection.ts";
import { Incomplete } from "./incomplete.rejection.ts";
import { SpecificsChanged } from "./specifics-changed.rejection.ts";
import { SubmissionConflict } from "./submission-conflict.rejection.ts";
import { choiceKey, PersonTap } from "./values.ts";
import type { AnswerInput, Choice, RuledAnswer } from "./values.ts";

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

export const rule = Effect.fn("DecisionDomain.rule")(function* rule(
  state: CardStateValue,
  record: Card,
  answer: Answer,
  provenance: Provenance,
  submittedAt: number,
  answeredBy: string
) {
  const prior = state.submissions.find(
    ({ submissionKey }) => submissionKey === answer.submissionKey
  );

  if (prior !== undefined) {
    return isSameSubmission(prior, answer, provenance)
      ? []
      : yield* new SubmissionConflict({ record });
  }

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
    new DecisionAnswered({
      values: render(axes, answer.values),
      rows: record.rows === undefined ? undefined : render(rows, rowCodes),
      note: answer.note,
      guardSeen: answer.guardSeen,
      contentDigest: record.contentDigest,
      provenance,
      submissionKey: answer.submissionKey,
      submittedAt,
      executableAt: submittedAt + record.undoForMs,
      cardId: record.id,
      cardRevision: record.cardRevision,
      answeredBy,
    }),
  ];
});
