import { Effect, Schema, Stream } from "effect";
import { Component, Subscription } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { answerLabel } from "../labels.js";
import type { DecisionEvent } from "../machine.js";
import { DecisionActor } from "../machine.js";
import { DecisionIntent } from "../schema.js";
import { DecisionView } from "../view.js";
import { SendDecisionEvent } from "./command.js";
import { DecisionCardMessage } from "./message.js";
import {
  DecisionCardModel,
  DecisionCardProps,
  pickedAnswer,
  receiptRef,
  sendsOnClick,
} from "./model.js";
import type { CardModel } from "./model.js";
import { decisionCardView } from "./view.js";

const isAccepted = Schema.is(DecisionView.cases.Accepted);

const isSubmitting = Schema.is(DecisionView.cases.Submitting);

const noPicks = { picks: {}, rowPicks: {} };

const sendEvent = (event: typeof DecisionEvent.Type) =>
  SendDecisionEvent.make({ event });

const submit = (intent: typeof DecisionIntent.Type) =>
  sendEvent({ intent, type: "SUBMIT" });

const draftText = (model: CardModel) => {
  const answer = pickedAnswer(model);
  const { decision } = model.view;

  return answer === undefined
    ? `${decision.title}: `
    : `${decision.title}: ${answerLabel(decision, answer)}`;
};

const viewChanges = Subscription.make(
  "decision/views",
  Stream.unwrap(
    DecisionActor.pipe(
      Effect.map(({ views }) =>
        views.pipe(
          Stream.map((view) => DecisionCardMessage.ChangedView({ view }))
        )
      )
    )
  )
);

export const DecisionCard = Html.component({
  name: "DecisionCard",
  props: DecisionCardProps,
  model: DecisionCardModel,
  message: DecisionCardMessage,
}).make({
  init: ($) => ({ ...noPicks, view: $.props.view }),
  subscriptions: () => [viewChanges],
  update: {
    ChangedView: ($, { view }) => {
      const previous = $.model.view;

      const sameQuestion =
        previous.decision.revision === view.decision.revision;

      const next = $.set({
        ...(sameQuestion ? $.model : noPicks),
        view,
      });

      return isSubmitting(previous) && isAccepted(view)
        ? next.run(HtmlCommand.focus(receiptRef, () => Component.noop))
        : next;
    },
    ClickedAnswerNow: ($) => $.run(sendEvent({ type: "REOPEN" })),
    ClickedCheck: ($) => $.run(sendEvent({ type: "CHECK" })),
    ClickedEdit: ($) =>
      $.run(
        submit(
          DecisionIntent.cases.Edit.make({
            mode: "replace",
            text: draftText($.model),
          })
        )
      ),
    ClickedLater: ($) =>
      $.run(submit(DecisionIntent.cases.Defer.make({ until: null }))),
    ClickedOption: ($, { key, value }) =>
      sendsOnClick($.model.view.decision)
        ? $.run(
            submit(
              DecisionIntent.cases.Answer.make({ values: { [key]: value } })
            )
          )
        : $.evolve({ picks: { ...$.model.picks, [key]: value } }),
    ClickedRetry: ($) => $.run(sendEvent({ type: "RETRY" })),
    ClickedRowOption: ($, { key, value }) =>
      $.evolve({ rowPicks: { ...$.model.rowPicks, [key]: value } }),
    ClickedSend: ($) => {
      const answer = pickedAnswer($.model);

      return answer === undefined ? $.model : $.run(submit(answer));
    },
    ClickedUndo: ($) => $.run(sendEvent({ type: "UNDO" })),
  },
  view: (h, model) => decisionCardView(h, model, h.props.timeZone),
});
