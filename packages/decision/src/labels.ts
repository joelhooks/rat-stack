import type { Decision, DecisionAnswer, DecisionAxis } from "./schema.js";
import { rowsOf } from "./submission.js";

type Axis = typeof DecisionAxis.Type;

type Choices = Readonly<Record<string, string>>;

const chosenLabels = (axes: readonly Axis[], choices: Choices) =>
  axes.flatMap(({ key, options }) => {
    const chosen = options.find(({ value }) => value === choices[key]);

    return chosen === undefined ? [] : [chosen.receiptLabel ?? chosen.label];
  });

export const answerLabel = (
  decision: typeof Decision.Type,
  { rows: rowChoices = {}, values }: DecisionAnswer
) => {
  const labels = chosenLabels(decision.axes, values);
  const rows = rowsOf(decision);
  const answered = chosenLabels(rows, rowChoices).length;

  const parts = [
    ...(labels.length === 0 ? ["Answered"] : labels),
    ...(answered === 0 ? [] : [`${answered} of ${rows.length} rows`]),
  ];

  return parts.join(", ");
};

const axisLine = ({ label, options, suggest }: Axis) => {
  const choices = options.map((option) =>
    option.value === suggest ? `${option.label} (recommended)` : option.label
  );

  return `${label}: ${choices.join(" / ")}`;
};

export const plainTextPrompt = (decision: typeof Decision.Type) =>
  [
    decision.title,
    ...(decision.why === undefined ? [] : [decision.why]),
    ...decision.axes.map(axisLine),
    ...rowsOf(decision).map(axisLine),
    "Reply with your choice.",
  ].join("\n");
