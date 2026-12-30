import {
  AnswerInput,
  choiceKey,
  Revision,
} from "@rat-stack/decision-domain/values";
import { Option, Schema } from "effect";

import type { Card } from "./inbox.ts";

export const Draft = Schema.Struct({
  contentDigest: Schema.String,
  cardRevision: Revision,
  attempt: Schema.Natural,
  choice: Schema.NullOr(Schema.String),
  rows: Schema.Record(Schema.String, Schema.String),
  note: Schema.String,
  readTicked: Schema.Boolean,
  guardSeen: Schema.NullOr(Schema.String),
});

export type DraftValue = typeof Draft.Type;

const blank = (
  { contentDigest, cardRevision }: Card,
  note: string
): DraftValue => ({
  contentDigest,
  cardRevision,
  attempt: 0,
  choice: null,
  rows: {},
  note,
  readTicked: false,
  guardSeen: null,
});

export const fitsCard = (draft: DraftValue, card: Card) =>
  draft.contentDigest === card.contentDigest &&
  draft.cardRevision === card.cardRevision;

export const draftFor = (
  drafts: Readonly<Record<string, DraftValue>>,
  card: Card
): DraftValue => {
  const draft = drafts[card.id];

  return draft !== undefined && fitsCard(draft, card)
    ? draft
    : blank(card, draft?.note ?? "");
};

export const hasPicks = ({ choice, readTicked, rows }: DraftValue) =>
  choice !== null || readTicked || Object.keys(rows).length > 0;

const offers = (
  options: readonly { readonly value: string }[],
  picked: string | null | undefined
) => options.some(({ value }) => value === picked);

export const Missing = Schema.TaggedUnion({
  Choice: {},
  Rows: { left: Schema.Natural },
  Guard: {},
});

export const missingFrom = (
  { choices, guard, rows }: Card,
  draft: DraftValue
): Option.Option<typeof Missing.Type> => {
  if (!offers(choices, draft.choice)) {
    return Option.some(Missing.cases.Choice.make({}));
  }

  const left = (rows ?? []).filter(
    ({ key, options }) => !offers(options, draft.rows[key])
  ).length;

  if (left > 0) {
    return Option.some(Missing.cases.Rows.make({ left }));
  }

  return guard !== undefined && (!draft.readTicked || draft.guardSeen === null)
    ? Option.some(Missing.cases.Guard.make({}))
    : Option.none();
};

const decodeAnswer = Schema.decodeUnknownOption(AnswerInput);

export const submissionKeyFor = (session: string, { attempt }: DraftValue) =>
  `web-desk.${session}.${String(attempt)}`;

export const answerFrom = (
  card: Card,
  draft: DraftValue,
  session: string
): Option.Option<typeof AnswerInput.Type> =>
  Option.isSome(missingFrom(card, draft))
    ? Option.none()
    : decodeAnswer({
        values: { [choiceKey]: draft.choice },
        rows: card.rows === undefined ? undefined : draft.rows,
        note: draft.note.trim() === "" ? undefined : draft.note,
        contentDigest: draft.contentDigest,
        cardRevision: draft.cardRevision,
        guardSeen:
          card.guard === undefined ? undefined : (draft.guardSeen ?? undefined),
        submissionKey: submissionKeyFor(session, draft),
      });
