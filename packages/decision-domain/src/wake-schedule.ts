import * as Match from "effect/Match";
import * as Schema from "effect/Schema";

import type { DecisionCardEvent } from "./card-state.ts";
import { DecisionId, SubmissionKey, Timestamp } from "./values.ts";

export const Wake = Schema.Struct({
  wakeId: Schema.NonEmptyString.annotate({
    description: "Stable for one answer, so a repeated delivery can be dropped",
  }),
  to: Schema.Literal("switchboard"),
  cardId: DecisionId,
  submissionKey: SubmissionKey,
  executableAt: Timestamp,
});

export const WakeStep = Schema.TaggedUnion({
  Schedule: { wake: Wake },
  Cancel: { submissionKey: SubmissionKey },
  Ignore: {},
});

const ignore = () => WakeStep.cases.Ignore.make({});

export const wakeOf = ({
  cardId,
  submissionKey,
  executableAt,
}: Pick<
  typeof Wake.Type,
  "cardId" | "executableAt" | "submissionKey"
>): typeof Wake.Type => ({
  wakeId: `${cardId}/${submissionKey}`,
  to: "switchboard",
  cardId,
  submissionKey,
  executableAt,
});

export const wakeStepOf = (event: DecisionCardEvent): typeof WakeStep.Type =>
  Match.valueTags(event, {
    DecisionAnswered: (answer) =>
      WakeStep.cases.Schedule.make({ wake: wakeOf(answer) }),
    DecisionUndone: ({ submissionKey }) =>
      WakeStep.cases.Cancel.make({ submissionKey }),
    AnswerReleased: ignore,
    DecisionAnnotated: ignore,
    DecisionNoted: ignore,
    DecisionClosed: ignore,
    DecisionOpened: ignore,
    DecisionProposed: ignore,
    DecisionRetiered: ignore,
    DecisionSnoozed: ignore,
    DecisionTriaged: ignore,
    DecisionWoken: ignore,
    InvestigationStarted: ignore,
    SideChatTied: ignore,
    ProgressReported: ignore,
    SnoozeExpired: ignore,
  });

export const foldWakes = (
  wakes: readonly (typeof Wake.Type)[],
  event: DecisionCardEvent
): readonly (typeof Wake.Type)[] =>
  WakeStep.match(wakeStepOf(event), {
    Schedule: ({ wake }) => [
      ...wakes.filter(({ wakeId }) => wakeId !== wake.wakeId),
      wake,
    ],
    Cancel: ({ submissionKey }) =>
      wakes.filter((wake) => wake.submissionKey !== submissionKey),
    Ignore: () => wakes,
  });
