import { Schema } from "effect";

export const DecisionId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9._:-]{1,48}$/u)
).annotate({
  description:
    "Unique per question asked. A recurring card needs a fresh id each time.",
});

export const Revision = Schema.Int.check(
  Schema.isBetween({ maximum: 999_999_999, minimum: 0 })
);

export const Timestamp = Schema.Natural.annotate({
  description: "Milliseconds since the Unix epoch",
});

const Name = Schema.NonEmptyString.check(Schema.isMaxLength(64));

const Label = Schema.NonEmptyString.check(Schema.isMaxLength(200));

export const DecisionOption = Schema.Struct({
  value: Name,
  label: Label,
  receiptLabel: Schema.optionalKey(Label).annotate({
    description: "Past-tense label for the receipt, such as Approved",
  }),
});

const distinct = (values: readonly string[]) =>
  new Set(values).size === values.length;

export const DecisionAxis = Schema.Struct({
  key: Name,
  label: Label,
  options: Schema.NonEmptyArray(DecisionOption),
  suggest: Schema.optionalKey(Name),
}).check(
  Schema.makeFilter(
    ({ options, suggest }) => {
      const values = options.map(({ value }) => value);

      return (
        distinct(values) && (suggest === undefined || values.includes(suggest))
      );
    },
    { description: "distinct option values, with any suggestion among them" }
  )
);

const Axes = Schema.NonEmptyArray(DecisionAxis).check(
  Schema.makeFilter((axes) => distinct(axes.map(({ key }) => key)), {
    description: "distinct keys",
  })
);

export const Decision = Schema.Struct({
  id: DecisionId,
  kind: Schema.optionalKey(Schema.Literals(["approval", "question"])).annotate({
    description: "What the open card asks for. Defaults to an approval.",
  }),
  revision: Revision,
  title: Label,
  why: Schema.optionalKey(Schema.NonEmptyString),
  axes: Axes,
  rows: Schema.optionalKey(Axes),
  contentDigest: Schema.optionalKey(
    Schema.NonEmptyString.check(Schema.isMaxLength(128))
  ),
});

const Choices = Schema.Record(Schema.String, Schema.String);

export const DecisionIntent = Schema.TaggedUnion({
  Answer: {
    values: Choices,
    rows: Schema.optionalKey(Choices),
    note: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4000))),
  },
  Defer: { until: Schema.NullOr(Timestamp) },
  Edit: { text: Schema.String, mode: Schema.Literals(["append", "replace"]) },
});

export type DecisionAnswer = typeof DecisionIntent.cases.Answer.Type;

export const Settlement = Schema.Literals(["admitted", "recorded"]).annotate({
  description:
    "admitted: the transport took the answer. recorded: the owner holds it.",
});

export const SubmitReceipt = Schema.TaggedUnion({
  Accepted: {
    settlement: Settlement,
    at: Timestamp,
    undoForMs: Schema.Natural,
  },
  Deferred: { revision: Revision, until: Schema.NullOr(Timestamp) },
  Drafted: {},
});

const DecisionStepProgress = Schema.Struct({
  key: Name,
  label: Label,
  stage: Schema.Literals(["waiting", "running", "done", "failed"]),
});

export const DecisionProgress = Schema.Struct({
  sequence: Schema.Natural.annotate({
    description: "Rises with every update. A lower one never replaces it.",
  }),
  stage: Schema.Literals(["queued", "in_progress", "completed", "failed"]),
  steps: Schema.optionalKey(
    Schema.NonEmptyArray(DecisionStepProgress).check(
      Schema.makeFilter((steps) => distinct(steps.map(({ key }) => key)), {
        description: "distinct keys",
      })
    )
  ),
});

export const ClosedReason = Schema.Literals(["resolved", "replaced"]);

export const DecisionRecord = Schema.TaggedUnion({
  Open: { revision: Revision, decision: Decision },
  Answered: {
    revision: Revision,
    intent: DecisionIntent.cases.Answer,
    at: Timestamp,
    undoForMs: Schema.Natural,
    progress: Schema.optionalKey(DecisionProgress),
  },
  Deferred: { revision: Revision, until: Schema.NullOr(Timestamp) },
  Closed: { revision: Revision, reason: ClosedReason },
});

export const SubmissionKey = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9._:-]{1,48}:r\d{1,9}:[adeu]$/u)
);

export const Submission = Schema.Struct({
  key: SubmissionKey,
  decisionId: DecisionId,
  revision: Revision,
  intent: DecisionIntent,
  contentDigest: Schema.optionalKey(Schema.NonEmptyString),
});

export const UndoRequest = Schema.Struct({
  key: SubmissionKey,
  decisionId: DecisionId,
  revision: Revision,
});

export const UndoReceipt = Schema.Struct({ revision: Revision }).annotate({
  description: "The reopened question's revision, higher than the undone one",
});

export const FailureReason = Schema.Literals([
  "closed",
  "conflict",
  "content-changed",
  "defect",
  "disabled",
  "forbidden",
  "not-offered",
  "offline",
  "rejected",
  "timeout",
  "unavailable",
  "unexpected-receipt",
]);

export const RemoteEffect = Schema.Literals(["not-applied", "unknown"]);

export const DecisionFailureView = Schema.Struct({
  effect: RemoteEffect,
  reason: FailureReason,
  retryable: Schema.Boolean,
});

export const DecisionNotice = Schema.Literals([
  "answered-elsewhere",
  "check-failed",
  "still-unknown",
  "undo-failed",
  "undo-too-late",
  "undo-unknown",
]);

export const DecisionPolicy = Schema.Struct({
  replaySafe: Schema.Boolean.annotate({
    description:
      "The host drops a repeated submission key, so an unknown send may retry",
  }),
  submitTimeoutMs: Schema.Int.check(Schema.isGreaterThan(0)),
});
