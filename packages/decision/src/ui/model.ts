import { Schema } from "effect";
import { Html } from "effect/ui/html";

import { DecisionIntent } from "../schema.js";
import type { Decision } from "../schema.js";
import { isOffered, rowsOf } from "../submission.js";
import { DecisionView } from "../view.js";

const Picks = Schema.Record(Schema.String, Schema.String);

export const DecisionCardProps = Schema.Struct({
  timeZone: Schema.NonEmptyString.annotate({
    description: "IANA time zone for receipt times",
  }),
  view: DecisionView,
});

export const DecisionCardModel = Schema.Struct({
  picks: Picks,
  rowPicks: Picks,
  view: DecisionView,
});

export type CardModel = typeof DecisionCardModel.Type;

export const receiptRef = Html.ref("DecisionReceipt", "p");

export const sendsOnClick = (decision: typeof Decision.Type) =>
  decision.axes.length === 1 && rowsOf(decision).length === 0;

export const pickedAnswer = ({ picks, rowPicks, view }: CardModel) => {
  const answer = DecisionIntent.cases.Answer.make(
    Object.keys(rowPicks).length === 0
      ? { values: picks }
      : { rows: rowPicks, values: picks }
  );

  return isOffered(view.decision, answer) ? answer : undefined;
};
