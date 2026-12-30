import { DecisionId, Revision, Timestamp } from "@rat-stack/decision";
import * as Schema from "effect/Schema";

export { DecisionId, Revision, Timestamp } from "@rat-stack/decision";

const text = (maximum: number) =>
  Schema.NonEmptyString.check(Schema.isMaxLength(maximum));

const distinct = (values: readonly string[]) =>
  new Set(values).size === values.length;

export const Bucket = Schema.Literals(["urgent", "waiting", "someday"]);

export const Need = Schema.Literals(["decision", "approval", "hands"]);

export const CardState = Schema.Literals([
  "proposed",
  "open",
  "snoozed",
  "answered",
  "closed",
]);

export const CardLifecycle = Schema.Literals([
  "open",
  "submitted",
  "queued",
  "in_progress",
  "done",
  "failed",
  "undone",
]);

export const InboxCounts = Schema.Struct({
  urgent: Schema.Natural,
  waiting: Schema.Natural,
  someday: Schema.Natural,
});

export const DeskName = text(64);

export const PersonId = text(128);

export const Reference = text(256);

export const Sha256 = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));

export const WriteKey = text(200);

export const SubmissionKey = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9._:-]{1,128}$/u)
);

export const ThreadRef = Schema.Struct({
  environmentId: Reference,
  threadId: Reference,
  messageId: Schema.optional(Reference),
});

export const SideChatRef = Schema.Struct({
  environmentId: Reference,
  threadId: Reference,
});

export const Fact = Schema.Struct({ k: text(80), v: text(1000) });

export const Choice = Schema.Struct({
  value: text(64),
  label: text(200),
  receiptLabel: Schema.optional(text(200)).annotate({
    description: "Past-tense label for the receipt, such as Approved",
  }),
  // oxlint-disable-next-line unicorn/no-thenable -- the signed-off card contract names this field then, and the schema only allows a string, so await never calls it
  then: Schema.optional(text(1000)).annotate({
    description: "What happens if the person picks this",
  }),
});

const Choices = Schema.NonEmptyArray(Choice).check(
  Schema.makeFilter((choices) => distinct(choices.map(({ value }) => value)), {
    description: "distinct choice values",
  })
);

const Suggestion = Schema.optional(text(64)).annotate({
  description:
    "The value that wears the suggested badge. It never fills in an answer.",
});

export const ChoiceRow = Schema.Struct({
  key: text(64),
  label: text(200),
  options: Choices,
  suggest: Suggestion,
});

export const ChoiceRows = Schema.NonEmptyArray(ChoiceRow).check(
  Schema.makeFilter((rows) => distinct(rows.map(({ key }) => key)), {
    description: "distinct row keys",
  })
);

export const Guard = Schema.Struct({
  class: text(64),
  specifics: text(4000).annotate({
    description: "The exact words the person must have seen before answering",
  }),
});

export const Reversible = Schema.Struct({
  value: Schema.Boolean,
  why: Schema.String,
});

export const CardContent = Schema.Struct({
  title: text(90),
  statusSummary: text(150),
  facts: Schema.optional(Schema.Array(Fact)),
  why: Schema.optional(Schema.NonEmptyString),
  autoExpandContext: Schema.optional(Schema.Boolean),
  choices: Choices,
  suggest: Suggestion,
  rows: Schema.optional(ChoiceRows),
  guard: Schema.optional(Guard),
  threadRef: Schema.optional(ThreadRef),
  reversible: Schema.optional(Reversible),
  sideChatRef: Schema.optional(SideChatRef),
});

const placement = { bucket: Bucket, need: Need };

const undoWindow = {
  undoForMs: Schema.optional(Schema.Natural).annotate({
    description:
      "How long an answer can be taken back. Defaults to ten seconds.",
  }),
};

const { sideChatRef: _personOwnsSideChat, ...proposable } = CardContent.fields;

export const ProposalDraft = Schema.Struct({
  ...proposable,
  ...placement,
  ...undoWindow,
});

export const CardDraft = Schema.Struct({
  ...ProposalDraft.fields,
  sideChatRef: CardContent.fields.sideChatRef,
  ownerDesk: DeskName,
});

export const CardPatch = Schema.Struct({
  bucket: Schema.optional(Bucket),
  title: Schema.optional(CardContent.fields.title),
  statusSummary: Schema.optional(CardContent.fields.statusSummary),
  choices: Schema.optional(Choices),
  facts: Schema.optional(Schema.NullOr(Schema.Array(Fact))),
  why: Schema.optional(Schema.NullOr(Schema.NonEmptyString)),
  autoExpandContext: Schema.optional(Schema.Boolean),
  suggest: Schema.optional(Schema.NullOr(text(64))),
  rows: Schema.optional(Schema.NullOr(ChoiceRows)),
  guard: Schema.optional(Schema.NullOr(Guard)),
  threadRef: Schema.optional(Schema.NullOr(ThreadRef)),
  reversible: Schema.optional(Schema.NullOr(Reversible)),
  sideChatRef: Schema.optional(Schema.NullOr(SideChatRef)),
}).annotate({
  description: "Fields left out stay as they are. Null clears a field.",
});

export const CardBody = Schema.Struct({
  ...CardContent.fields,
  ...placement,
  ownerDesk: DeskName,
  undoForMs: Schema.Natural,
  cardRevision: Revision,
  contentDigest: Sha256,
  choicesHash: Sha256,
  specificsHash: Schema.optional(Sha256),
});

export const NoteBody = text(4000);

export const SaidInChat = Schema.Struct({
  threadId: Reference,
  messageId: Reference,
  delegated: Schema.Boolean,
});

export const PersonNote = Schema.Struct({
  noteId: Sha256,
  at: Timestamp,
  body: NoteBody,
  cardRevision: Revision,
  receiptId: Reference,
  answeredAt: Schema.optional(Timestamp),
  saidInChat: Schema.optional(SaidInChat),
  withdrawn: Schema.optional(Schema.Boolean),
  withdrawalNotice: Schema.optional(NoteBody),
});

export const NoteAuthor = Schema.TaggedUnion({
  Switchboard: {},
  SideChatAgent: { threadId: Reference },
});

export const Note = Schema.Struct({
  at: Timestamp,
  author: NoteAuthor,
  body: NoteBody,
});

export const SnoozeReason = Schema.Literals([
  "later",
  "investigating",
]).annotate({
  description:
    "later: the person chose a time. investigating: a side chat is working on it and may wake it.",
});

const Codes = Schema.Record(Schema.String, Schema.String);

export const AnswerInput = Schema.Struct({
  values: Codes.annotate({
    description:
      "The chosen value under the key `choice`. Nothing is filled in from a suggestion.",
  }),
  rows: Schema.optional(Codes),
  note: Schema.optional(Schema.String.check(Schema.isMaxLength(4000))),
  contentDigest: Sha256.annotate({
    description: "The digest of the card the person was looking at",
  }),
  cardRevision: Revision,
  guardSeen: Schema.optional(Sha256).annotate({
    description:
      "The specificsHash of the guard text the person saw. Required on a guarded card.",
  }),
  submissionKey: SubmissionKey,
});

export const PersonTap = Schema.TaggedStruct("PersonTap", {
  surface: text(64),
  saidInChat: Schema.optional(SaidInChat),
  t3MessageId: Schema.optional(Reference).annotate({
    description:
      "The T3 message that showed the card. It is a reference for the reader and proves nothing.",
  }),
  receiptId: Reference,
}).annotate({
  description:
    "A signed-in person tapped the card or answered in its bound side chat. Chat answers require saidInChat and the person's words.",
});

const editFields = Schema.Struct({
  title: CardPatch.fields.title,
  statusSummary: CardPatch.fields.statusSummary,
  why: CardPatch.fields.why,
  facts: CardPatch.fields.facts,
  autoExpandContext: CardPatch.fields.autoExpandContext,
  dropChoice: Schema.optional(Choice.fields.value),
});

export const EditPatch = Schema.StructWithRest(editFields, [
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- preserve excess keys only until the allowlist rejects them
  Schema.Record(Schema.String, Schema.Unknown),
]).check(
  Schema.makeFilter((value) =>
    Object.keys(value).every((key) => Object.hasOwn(editFields.fields, key))
      ? undefined
      : "Only edit title, summary, facts, why, context visibility or dropChoice."
  )
);

export const EditSnapshot = Schema.Struct({
  title: CardContent.fields.title,
  statusSummary: CardContent.fields.statusSummary,
  why: CardContent.fields.why,
  facts: CardContent.fields.facts,
  autoExpandContext: CardContent.fields.autoExpandContext,
  choices: Choices,
  suggest: Suggestion,
});

export const PersonEdit = Schema.Struct({
  at: Timestamp,
  note: NoteBody,
  saidInChat: SaidInChat,
  takesBack: Schema.optional(Reference),
  before: EditSnapshot,
  after: EditSnapshot,
});

const personEdits = Schema.optional(Schema.Array(PersonEdit));

const RenderedChoices = Schema.Record(Schema.String, Choice).annotate({
  description: "Each answered key with the label the person saw",
});

export const RuledAnswer = Schema.Struct({
  personEdits,
  values: RenderedChoices,
  rows: Schema.optional(RenderedChoices),
  note: AnswerInput.fields.note,
  guardSeen: Schema.optional(Sha256),
  contentDigest: Sha256,
  provenance: PersonTap,
  submissionKey: SubmissionKey,
  submittedAt: Timestamp,
  executableAt: Timestamp,
  cardId: DecisionId,
  cardRevision: Revision,
  answeredBy: PersonId,
});

export const SubmissionReceipt = Schema.Struct({
  submissionKey: SubmissionKey,
  receiptId: Reference,
  submittedAt: Timestamp,
  executableAt: Timestamp,
  undoneAt: Schema.optional(Timestamp),
});

export const ProgressStage = Schema.Literals([
  "queued",
  "in_progress",
  "done",
  "failed",
]);

const ProgressStep = Schema.Struct({
  key: text(64),
  label: text(200),
  stage: Schema.Literals(["waiting", "running", "done", "failed"]),
});

export const Progress = Schema.Struct({
  sequence: Schema.Natural.annotate({
    description: "Rises with every update. A lower one never replaces it.",
  }),
  stage: ProgressStage,
  steps: Schema.optional(
    Schema.NonEmptyArray(ProgressStep).check(
      Schema.makeFilter((steps) => distinct(steps.map(({ key }) => key)), {
        description: "distinct step keys",
      })
    )
  ),
});

export const CloseReason = Schema.Literals(["resolved", "replaced", "covered"]);

export const Closing = Schema.Struct({
  reason: CloseReason,
  withdrawn: Schema.optional(Schema.Boolean),
  quote: Schema.optional(text(4000)),
  closedAt: Timestamp,
});

export const CardStanding = Schema.Struct({
  id: DecisionId,
  state: CardState,
  lifecycle: CardLifecycle,
  personBucketPin: Schema.Boolean,
  snoozedUntil: Schema.optional(Timestamp),
  snoozeReason: Schema.optional(SnoozeReason),
  notes: Schema.Array(Note),
  personEdits,
  personNotes: Schema.optional(Schema.Array(PersonNote)),
  withDesk: Schema.optional(
    Schema.Struct({ noteId: Sha256, until: Timestamp })
  ),
  receipts: Schema.Array(SubmissionReceipt),
  answer: Schema.optional(RuledAnswer),
  releasedAt: Schema.optional(Timestamp).annotate({
    description: "When the undo window closed and the owner was woken",
  }),
  progress: Schema.optional(Progress),
  closing: Schema.optional(Closing),
  contentChangedAt: Schema.optional(Timestamp),
  createdAt: Timestamp,
  openedAt: Schema.optional(Timestamp).annotate({
    description: "Absent until Switchboard shows the card to a person",
  }),
  updatedAt: Timestamp,
});

export const CardRecord = Schema.Struct({
  ...CardStanding.fields,
  ...CardBody.fields,
});

export const BulletinId = DecisionId;

export const BulletinContent = Schema.Struct({
  bucket: Bucket,
  headline: text(150),
  body: Schema.NonEmptyString,
  ownerDesk: DeskName,
  threadRef: Schema.optional(ThreadRef),
});

export const BulletinRecord = Schema.Struct({
  id: BulletinId,
  ...BulletinContent.fields,
  postedAt: Timestamp,
  acknowledgedAt: Schema.optional(Timestamp),
});

export const WriteReceipt = Schema.Struct({
  key: WriteKey,
  command: Schema.NonEmptyString,
  digest: Sha256,
});

export const choiceKey = "choice";

export const defaultUndoForMs = 10_000;

export const deskWaitMs = 86_400_000;

export const defaultInvestigationMs = 3_600_000;

export const receiptFor = (
  record: Pick<typeof CardRecord.Type, "receipts">,
  submissionKey: string
) => record.receipts.find((receipt) => receipt.submissionKey === submissionKey);
