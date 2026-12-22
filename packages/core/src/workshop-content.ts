import { DateTime, Option, Schema } from "effect";

export const WorkshopItemId = Schema.String.check(
  Schema.isPattern(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/u)
);

const Utc = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u),
  Schema.makeFilter((value) => Option.isSome(DateTime.make(value)))
);

export const WorkshopBlock = Schema.Struct({
  end: Schema.String,
  id: WorkshopItemId,
  kind: Schema.Literals(["block", "break"]),
  name: Schema.String,
  start: Schema.String,
});

export const WorkshopRun = Schema.Struct({
  blocks: Schema.Array(WorkshopBlock),
  date: Schema.String,
  end: Schema.String,
  label: Schema.String,
  localNote: Schema.String,
  start: Schema.String,
});

export const WorkshopPrepItem = Schema.Struct({
  id: WorkshopItemId,
  item: Schema.String,
  needs: Schema.optional(Schema.Literal("starterPublic")),
  optional: Schema.optional(Schema.Boolean),
  proof: Schema.NullOr(Schema.String),
});

export const WorkshopLink = Schema.Struct({
  needs: Schema.optional(Schema.Literal("starterPublic")),
  public: Schema.Boolean,
  repo: Schema.String,
  url: Schema.String,
  why: Schema.String,
});

export const PublishedExercise = Schema.Struct({
  body: Schema.String,
  id: WorkshopItemId,
  section: WorkshopItemId,
  status: Schema.Literal("published"),
  title: Schema.String,
});

export const WorkshopPrep = Schema.Struct({
  items: Schema.Array(WorkshopPrepItem),
  status: Schema.Literals(["published", "not-yet-published"]),
});

export const WorkshopLinks = Schema.Struct({
  links: Schema.Array(WorkshopLink),
  status: Schema.Literals(["published", "not-yet-published"]),
});

const ScheduledBlock = Schema.Struct({
  ...WorkshopBlock.fields,
  end: Utc,
  name: Schema.NonEmptyString,
  start: Utc,
}).check(Schema.makeFilter((block) => block.start < block.end));

export const ScheduledRun = Schema.Struct({
  ...WorkshopRun.fields,
  blocks: Schema.Array(ScheduledBlock),
  date: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)),
  end: Utc,
  label: Schema.NonEmptyString,
  start: Utc,
}).check(
  Schema.makeFilter(
    (run) =>
      run.start < run.end &&
      run.start.startsWith(run.date) &&
      run.end.startsWith(run.date) &&
      run.blocks.every(
        (block, index) =>
          block.start >= run.start &&
          block.end <= run.end &&
          (index === 0 ||
            block.start >= (run.blocks[index - 1]?.end ?? run.start))
      ) &&
      new Set(run.blocks.map((block) => block.id)).size === run.blocks.length
  )
);

export const WorkshopPublicData = Schema.Struct({
  exercises: Schema.Array(PublishedExercise),
  links: WorkshopLinks,
  prep: WorkshopPrep,
  runs: Schema.Array(ScheduledRun),
});

export const SetupStep = Schema.Int.check(
  Schema.isBetween({ maximum: 7, minimum: 1 })
);

const joinDetails = [
  /zoom\.(?:us|com)\b/iu,
  /\bmeeting\s*(?:id|number)\b/iu,
  /\bpass\s*code\b/iu,
  /[?&]pwd=/iu,
  /\b\d{3}[\s-]?\d{3,4}[\s-]?\d{4}\b/u,
];

export const carriesJoinDetails = (text: string) =>
  joinDetails.some((pattern) => pattern.test(text));

const PlainText = Schema.NonEmptyString.check(
  Schema.makeFilter(
    (text: string) =>
      !carriesJoinDetails(text) ||
      "This text carries workshop join details: a Zoom link, a meeting ID, or a passcode. Join details go out only in the workshop email."
  )
);

export const GuideRow = Schema.Struct({
  fix: PlainText,
  keywords: Schema.Array(PlainText),
  steps: Schema.NonEmptyArray(SetupStep),
  symptom: PlainText,
  tested: Schema.Boolean,
});

export const GuideTable = Schema.Struct({
  rows: Schema.Array(GuideRow),
});
