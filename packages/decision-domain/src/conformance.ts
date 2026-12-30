import { Effect, Schema } from "effect";

import { AckBulletin } from "./ack-bulletin.command.ts";
import { AnnotateDecision } from "./annotate-decision.command.ts";
import { CloseDecision } from "./close-decision.command.ts";
import { DecisionActor } from "./decision-actor.context.ts";
import { EditDecision } from "./edit-decision.command.ts";
import { NoteDecision } from "./note-decision.command.ts";
import { OpenDecision } from "./open-decision.command.ts";
import { PostBulletin } from "./post-bulletin.command.ts";
import { ProposeDecision } from "./propose-decision.command.ts";
import { ReportProgress } from "./report-progress.command.ts";
import { RetierDecision } from "./retier-decision.command.ts";
import { SleepForInvestigation } from "./sleep-for-investigation.command.ts";
import { SnoozeDecision } from "./snooze-decision.command.ts";
import { SubmitDecision } from "./submit-decision.command.ts";
import { TakeBackEdit } from "./take-back-edit.command.ts";
import { TriageDecision } from "./triage-decision.command.ts";
import { UndoDecision } from "./undo-decision.command.ts";
import {
  CardRecord,
  DecisionId,
  InboxCounts,
  Sha256,
  SnoozeReason,
  Timestamp,
} from "./values.ts";
import { WakeDecision } from "./wake-decision.command.ts";

export const CardCommand = Schema.Union([
  AnnotateDecision,
  CloseDecision,
  EditDecision,
  TakeBackEdit,
  NoteDecision,
  OpenDecision,
  ProposeDecision,
  ReportProgress,
  RetierDecision,
  SleepForInvestigation,
  SnoozeDecision,
  SubmitDecision,
  TriageDecision,
  UndoDecision,
  WakeDecision,
]);

export const BulletinCommand = Schema.Union([AckBulletin, PostBulletin]);

export const DecisionDomainStep = Schema.Struct({
  at: Timestamp,
  actor: DecisionActor,
  target: DecisionId,
  send: Schema.Union([CardCommand, BulletinCommand]),
});

export const DecisionDomainObservation = Schema.Struct({
  outcomes: Schema.Array(Schema.NonEmptyString).annotate({
    description:
      "One per step: changed, unchanged, or the tag of the rejection",
  }),
  card: Schema.NullOr(
    Schema.Struct({
      state: CardRecord.fields.state,
      lifecycle: CardRecord.fields.lifecycle,
      bucket: CardRecord.fields.bucket,
      snoozeReason: Schema.NullOr(SnoozeReason),
      personBucketPin: Schema.Boolean,
      cardRevision: CardRecord.fields.cardRevision,
      contentDigest: Sha256,
      choicesHash: Sha256,
      specificsHash: Schema.NullOr(Sha256),
      notes: Schema.Natural,
      personNotes: Schema.optional(Schema.Natural),
      receipts: Schema.Natural,
    })
  ),
  counts: InboxCounts,
  inbox: Schema.Array(DecisionId).annotate({
    description: "The open cards a person sees, in order",
  }),
  unreadBulletins: Schema.Natural,
  wakes: Schema.Array(Schema.NonEmptyString).annotate({
    description: "Every wake sent to Switchboard, by wakeId",
  }),
});

export const DecisionDomainVector = Schema.Struct({
  id: Schema.NonEmptyString,
  cardId: DecisionId,
  steps: Schema.Array(DecisionDomainStep),
  observeAt: Timestamp,
  expect: DecisionDomainObservation,
});

export const DecisionDomainVectors = Schema.Struct({
  version: Schema.Literal(1),
  cases: Schema.NonEmptyArray(DecisionDomainVector),
});

type Observation = typeof DecisionDomainObservation.Type;

export interface DecisionDomainAdapter {
  readonly step: (
    step: typeof DecisionDomainStep.Type
  ) => Effect.Effect<string>;
  readonly observe: Effect.Effect<Omit<Observation, "outcomes">>;
}

const sameField = {
  outcomes: Schema.toEquivalence(DecisionDomainObservation.fields.outcomes),
  card: Schema.toEquivalence(DecisionDomainObservation.fields.card),
  counts: Schema.toEquivalence(DecisionDomainObservation.fields.counts),
  inbox: Schema.toEquivalence(DecisionDomainObservation.fields.inbox),
  unreadBulletins: Schema.toEquivalence(
    DecisionDomainObservation.fields.unreadBulletins
  ),
  wakes: Schema.toEquivalence(DecisionDomainObservation.fields.wakes),
};

const mismatches = (actual: Observation, expected: Observation) =>
  Object.entries({
    outcomes: sameField.outcomes(actual.outcomes, expected.outcomes),
    card: sameField.card(actual.card, expected.card),
    counts: sameField.counts(actual.counts, expected.counts),
    inbox: sameField.inbox(actual.inbox, expected.inbox),
    unreadBulletins: sameField.unreadBulletins(
      actual.unreadBulletins,
      expected.unreadBulletins
    ),
    wakes: sameField.wakes(actual.wakes, expected.wakes),
  }).flatMap(([field, matches]) => (matches ? [] : [field]));

export const observeCard = (
  record: typeof CardRecord.Type | null
): Observation["card"] =>
  record === null
    ? null
    : {
        state: record.state,
        lifecycle: record.lifecycle,
        bucket: record.bucket,
        snoozeReason: record.snoozeReason ?? null,
        personBucketPin: record.personBucketPin,
        cardRevision: record.cardRevision,
        contentDigest: record.contentDigest,
        choicesHash: record.choicesHash,
        specificsHash: record.specificsHash ?? null,
        notes: record.notes.length,
        ...(record.personNotes === undefined
          ? undefined
          : { personNotes: record.personNotes.length }),
        receipts: record.receipts.length,
      };

export const runDecisionDomainVectors = Effect.fn(
  "DecisionDomain.conformance.run"
)(function* runDecisionDomainVectors<E, R>(
  { cases }: typeof DecisionDomainVectors.Type,
  open: (
    vector: typeof DecisionDomainVector.Type
  ) => Effect.Effect<DecisionDomainAdapter, E, R>
) {
  const ids = new Set<string>();
  const results: { readonly failures: string[]; readonly id: string }[] = [];

  for (const vector of cases) {
    const repeated = ids.has(vector.id) ? ["duplicate id"] : [];
    ids.add(vector.id);
    const adapter = yield* open(vector);
    const outcomes: string[] = [];

    for (const step of vector.steps) {
      outcomes.push(yield* adapter.step(step));
    }

    const actual = { ...(yield* adapter.observe), outcomes };

    results.push({
      failures: [...repeated, ...mismatches(actual, vector.expect)],
      id: vector.id,
    });
  }

  return results;
});
