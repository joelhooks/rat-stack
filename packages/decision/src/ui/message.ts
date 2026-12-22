import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { DecisionView } from "../view.js";

export const DecisionCardMessage = UiSchema.TaggedEnum({
  ChangedView: { view: DecisionView },
  ClickedAnswerNow: {},
  ClickedCheck: {},
  ClickedEdit: {},
  ClickedLater: {},
  ClickedOption: { key: Schema.String, value: Schema.String },
  ClickedRetry: {},
  ClickedRowOption: { key: Schema.String, value: Schema.String },
  ClickedSend: {},
  ClickedUndo: {},
});
