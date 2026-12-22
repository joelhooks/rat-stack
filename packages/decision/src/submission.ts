import { Record } from "effect";

import { DecisionIntent } from "./schema.js";
import type {
  Decision,
  DecisionAxis,
  Submission,
  UndoRequest,
} from "./schema.js";

export const submissionKey = (
  decisionId: string,
  revision: number,
  operation: "a" | "d" | "e" | "u"
) => `${decisionId}:r${revision}:${operation}`;

const operationOf = DecisionIntent.match({
  Answer: () => "a" as const,
  Defer: () => "d" as const,
  Edit: () => "e" as const,
});

export const submissionOf = (
  decision: Pick<typeof Decision.Type, "contentDigest" | "id" | "revision">,
  intent: typeof DecisionIntent.Type
): typeof Submission.Type => {
  const submission = {
    decisionId: decision.id,
    intent,
    key: submissionKey(decision.id, decision.revision, operationOf(intent)),
    revision: decision.revision,
  };

  return decision.contentDigest === undefined
    ? submission
    : { ...submission, contentDigest: decision.contentDigest };
};

export const undoRequestOf = ({
  id,
  revision,
}: Pick<typeof Decision.Type, "id" | "revision">): typeof UndoRequest.Type => ({
  decisionId: id,
  key: submissionKey(id, revision, "u"),
  revision,
});

export const rowsOf = ({
  rows,
}: Pick<typeof Decision.Type, "rows">): readonly (typeof DecisionAxis.Type)[] =>
  rows ?? [];

const everyChoiceOffered = (
  axes: readonly (typeof DecisionAxis.Type)[],
  choices: Readonly<Record<string, string>>
) =>
  Object.entries(choices).every(([key, choice]) =>
    axes.some(
      (axis) =>
        axis.key === key && axis.options.some(({ value }) => value === choice)
    )
  );

export const isOffered = (
  decision: Pick<typeof Decision.Type, "axes" | "rows">,
  intent: typeof DecisionIntent.Type
) =>
  DecisionIntent.match(intent, {
    Answer: ({ rows: rowChoices = {}, values }) =>
      decision.axes.every(({ key }) => Record.has(values, key)) &&
      everyChoiceOffered(decision.axes, values) &&
      everyChoiceOffered(rowsOf(decision), rowChoices),
    Defer: () => true,
    Edit: () => true,
  });
