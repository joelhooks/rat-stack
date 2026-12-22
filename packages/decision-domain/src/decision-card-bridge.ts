import {
  Decision,
  DecisionIntent,
  DecisionProgress,
  DecisionRecord,
} from "@rat-stack/decision";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { shownToPerson } from "./authority.ts";
import { choiceKey } from "./values.ts";
import type { CardRecord, ProgressStage, RuledAnswer } from "./values.ts";

type Card = typeof CardRecord.Type;

const decodeDecision = Schema.decodeEffect(Schema.fromJsonString(Decision));

const decodeAnswer = Schema.decodeEffect(
  Schema.fromJsonString(
    DecisionIntent.cases.Answer.mapFields(
      ({ _tag: _ignoredTag, ...fields }) => fields
    )
  )
);

const decodeProgress = Schema.decodeEffect(
  Schema.fromJsonString(DecisionProgress)
);

const stage = {
  queued: "queued",
  in_progress: "in_progress",
  done: "completed",
  failed: "failed",
} as const satisfies Record<typeof ProgressStage.Type, string>;

const codes = (rendered: (typeof RuledAnswer.Type)["values"]) =>
  Object.fromEntries(
    Object.entries(rendered).map(([key, { value }]) => [key, value])
  );

export const toDecision = Effect.fn("DecisionCardBridge.toDecision")(
  (record: Card) =>
    decodeDecision(
      JSON.stringify({
        id: record.id,
        kind: record.need === "decision" ? "question" : "approval",
        revision: record.cardRevision,
        title: record.title,
        why: record.why,
        axes: [
          {
            key: choiceKey,
            label: record.title,
            options: record.choices,
            suggest: record.suggest,
          },
        ],
        rows: record.rows,
        contentDigest: record.contentDigest,
      })
    )
);

const answered = Effect.fnUntraced(function* answered(
  { progress }: Card,
  answer: typeof RuledAnswer.Type
) {
  const chosen = yield* decodeAnswer(
    JSON.stringify({
      values: codes(answer.values),
      rows: answer.rows === undefined ? undefined : codes(answer.rows),
      note: answer.note,
    })
  );

  const record = DecisionRecord.cases.Answered.make({
    revision: answer.cardRevision,
    intent: DecisionIntent.cases.Answer.make(chosen),
    at: answer.submittedAt,
    undoForMs: answer.executableAt - answer.submittedAt,
  });

  return progress === undefined
    ? record
    : {
        ...record,
        progress: yield* decodeProgress(
          JSON.stringify({ ...progress, stage: stage[progress.stage] })
        ),
      };
});

export const toDecisionRecord = Effect.fn(
  "DecisionCardBridge.toDecisionRecord"
)(function* toDecisionRecord(record: Card) {
  if (!shownToPerson(record)) {
    return Option.none<typeof DecisionRecord.Type>();
  }

  const { answer, cardRevision: revision, closing, snoozedUntil } = record;

  if (closing !== undefined) {
    return Option.some(
      DecisionRecord.cases.Closed.make({
        revision,
        reason: closing.reason === "replaced" ? "replaced" : "resolved",
      })
    );
  }

  if (snoozedUntil !== undefined) {
    return Option.some(
      DecisionRecord.cases.Deferred.make({ revision, until: snoozedUntil })
    );
  }

  return Option.some(
    answer === undefined
      ? DecisionRecord.cases.Open.make({
          revision,
          decision: yield* toDecision(record),
        })
      : yield* answered(record, answer)
  );
});
