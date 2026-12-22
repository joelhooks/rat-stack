import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import { badgeOf } from "../badge.js";
import { answerLabel } from "../labels.js";
import { DecisionIntent } from "../schema.js";
import type { DecisionAnswer, DecisionAxis } from "../schema.js";
import { rowsOf } from "../submission.js";
import { DecisionView } from "../view.js";
import type { DecisionAction } from "../view.js";
import {
  clockLabel,
  failureCopy,
  noticeCopy,
  progressText,
  reasonCopy,
  receiptText,
} from "./copy.js";
import { DecisionCardMessage } from "./message.js";
import { pickedAnswer, receiptRef, sendsOnClick } from "./model.js";
import type { CardModel } from "./model.js";

type CardHtml = Html.H<typeof DecisionCardMessage.Type>;

type CardView = typeof DecisionView.Type;

type CardContent = readonly View.Input<typeof DecisionCardMessage.Type>[];

type Choices = Readonly<Record<string, string>>;

interface AxisState {
  readonly chosen: Choices;
  readonly disabled: boolean;
  readonly pressed: boolean;
  readonly sending: boolean;
  readonly toMessage: (choice: {
    readonly key: string;
    readonly value: string;
  }) => typeof DecisionCardMessage.Type;
}

const controlCopy = {
  check: "Check again",
  edit: "Edit",
  later: "Later",
  reopen: "Answer now",
  retry: "Try again",
  undo: "Undo",
} as const;

type Control = keyof typeof controlCopy;

const controlMessages = {
  check: DecisionCardMessage.ClickedCheck(),
  edit: DecisionCardMessage.ClickedEdit(),
  later: DecisionCardMessage.ClickedLater(),
  reopen: DecisionCardMessage.ClickedAnswerNow(),
  retry: DecisionCardMessage.ClickedRetry(),
  undo: DecisionCardMessage.ClickedUndo(),
} as const satisfies Record<Control, typeof DecisionCardMessage.Type>;

const controlsView = (
  h: CardHtml,
  actions: readonly (typeof DecisionAction.Type)[],
  controls: readonly Control[],
  labels: Partial<Record<Control, string>> = {}
) =>
  controls.flatMap((control) =>
    actions.includes(control)
      ? [
          h.button
            .key(control)
            .attrs({ "data-decision-intent": control, type: "button" })
            .on("click", controlMessages[control])
            .children(labels[control] ?? controlCopy[control]),
        ]
      : []
  );

const noticeView = (h: CardHtml, { notice }: CardView) =>
  notice !== null && h.p.attr("role", "status").children(noticeCopy[notice]);

const optionLabel = (
  { suggest }: typeof DecisionAxis.Type,
  { label, value }: (typeof DecisionAxis.Type)["options"][number],
  sending: boolean
) => {
  if (sending) {
    return `${label} · Sending…`;
  }

  return value === suggest ? `${label} · Recommended` : label;
};

const axisView = (
  h: CardHtml,
  axis: typeof DecisionAxis.Type,
  { chosen, disabled, pressed, sending, toMessage }: AxisState
) =>
  h.fieldset.key(axis.key).children(
    h.legend.children(axis.label),
    axis.options.map((option) => {
      const isChosen = chosen[axis.key] === option.value;

      const button = h.button
        .key(option.value)
        .attrs({ "data-decision-intent": "answer", type: "button" })
        .disabled(disabled)
        .on("click", toMessage({ key: axis.key, value: option.value }))
        .children(optionLabel(axis, option, sending && isChosen));

      return pressed
        ? button.attr("aria-pressed", isChosen ? "true" : "false")
        : button;
    })
  );

const questionView = (
  h: CardHtml,
  { decision }: CardView,
  axes: Pick<AxisState, "disabled" | "sending"> & {
    readonly chosen: Choices;
    readonly chosenRows: Choices;
  },
  ...controls: CardContent
) => {
  const state = {
    disabled: axes.disabled,
    pressed: !sendsOnClick(decision),
    sending: axes.sending,
  };

  return h.section.attr("aria-label", decision.title).children(
    h.h2.children(decision.title),
    decision.why !== undefined && h.p.children(decision.why),
    decision.axes.map((axis) =>
      axisView(h, axis, {
        ...state,
        chosen: axes.chosen,
        toMessage: DecisionCardMessage.ClickedOption,
      })
    ),
    rowsOf(decision).map((axis) =>
      axisView(h, axis, {
        ...state,
        chosen: axes.chosenRows,
        toMessage: DecisionCardMessage.ClickedRowOption,
      })
    ),
    h.div.children(...controls)
  );
};

const openView = (
  h: CardHtml,
  model: CardModel,
  labels?: Partial<Record<Control, string>>
) => {
  const { view } = model;
  const offered = view.actions.includes("answer");

  return questionView(
    h,
    view,
    {
      chosen: model.picks,
      chosenRows: model.rowPicks,
      disabled: !offered,
      sending: false,
    },
    offered &&
      !sendsOnClick(view.decision) &&
      h.button
        .attrs({ "data-decision-intent": "answer", type: "button" })
        .disabled(pickedAnswer(model) === undefined)
        .on("click", DecisionCardMessage.ClickedSend())
        .children("Send answer"),
    ...controlsView(h, view.actions, ["edit", "later", "reopen"], labels),
    noticeView(h, view)
  );
};

const noChoices: Choices = {};

const submittingView = (
  h: CardHtml,
  view: typeof DecisionView.cases.Submitting.Type
) => {
  const chosen = DecisionIntent.match(view.intent, {
    Answer: ({ rows = noChoices, values }: DecisionAnswer) => ({
      chosen: values,
      chosenRows: rows,
    }),
    Defer: () => ({ chosen: noChoices, chosenRows: noChoices }),
    Edit: () => ({ chosen: noChoices, chosenRows: noChoices }),
  });

  return questionView(
    h,
    view,
    { ...chosen, disabled: true, sending: true },
    h.span.attr("role", "status").children("Sending…")
  );
};

const stepsView = (
  h: CardHtml,
  { progress }: Pick<typeof DecisionView.cases.Accepted.Type, "progress">
) =>
  progress?.steps !== undefined &&
  h.details
    .key("steps")
    .children(
      h.summary.children("Steps"),
      h.ol.children(
        progress.steps.map(({ key, label, stage }) =>
          h.li.key(key).children(`${label} · ${stage}`)
        )
      )
    );

const receiptView = (
  h: CardHtml,
  view:
    | typeof DecisionView.cases.Accepted.Type
    | typeof DecisionView.cases.Undoing.Type,
  timeZone: string,
  suffix: readonly string[]
) =>
  h.div.children(
    h.p
      .key("receipt")
      .ref(receiptRef)
      .attrs({ role: "status", tabindex: "-1" })
      .children(
        [
          receiptText(view, timeZone),
          ...(view.progress === null ? [] : [progressText(view.progress)]),
          ...suffix,
        ].join(" · ")
      ),
    stepsView(h, view),
    ...controlsView(h, view.actions, ["undo"])
  );

const failureView = (
  h: CardHtml,
  view:
    | typeof DecisionView.cases.Checking.Type
    | typeof DecisionView.cases.Failed.Type,
  ...rest: CardContent
) =>
  h.section
    .attr("aria-label", view.decision.title)
    .children(
      h.h2.children(view.decision.title),
      h.p
        .attr("role", "alert")
        .children(
          `${failureCopy[view.failure.effect]} ${reasonCopy[view.failure.reason]}`
        ),
      ...rest
    );

const closedText = ({
  answer,
  decision,
  reason,
}: typeof DecisionView.cases.Closed.Type) =>
  [
    reason === "replaced" ? "Replaced" : "Closed elsewhere",
    decision.title,
    ...(answer === null
      ? []
      : [`You answered: ${answerLabel(decision, answer)}`]),
  ].join(" · ");

const bodyView = (h: CardHtml, model: CardModel, timeZone: string) =>
  DecisionView.match(model.view, {
    Accepted: (view) =>
      receiptView(
        h,
        view,
        timeZone,
        view.notice === null ? [] : [noticeCopy[view.notice]]
      ),
    Checking: (view) =>
      failureView(h, view, h.span.attr("role", "status").children("Checking…")),
    Closed: (view) => h.p.attr("role", "status").children(closedText(view)),
    Deferred: (view) =>
      h.div.children(
        h.p
          .attr("role", "status")
          .children(
            [
              view.until === null
                ? "Later"
                : `Later, until ${clockLabel(view.until, timeZone)}`,
              view.decision.title,
            ].join(" · ")
          ),
        ...controlsView(h, view.actions, ["reopen"])
      ),
    Edited: () =>
      h.div.children(
        h.p.attr("role", "status").children("Draft in composer"),
        openView(h, model, { reopen: "Back" })
      ),
    Failed: (view) =>
      failureView(
        h,
        view,
        ...controlsView(h, view.actions, ["retry", "check", "edit"]),
        noticeView(h, view)
      ),
    Idle: () => openView(h, model),
    Submitting: (view) => submittingView(h, view),
    Undoing: (view) => receiptView(h, view, timeZone, ["Undoing…"]),
  });

export const decisionCardView = (
  h: CardHtml,
  model: CardModel,
  timeZone: string
) => {
  const { label, tone } = badgeOf(model.view);

  return h.article
    .class("decision-card")
    .children(
      h.p.class(`decision-badge decision-badge-${tone}`).children(label),
      h.div.class("decision-body").children(bodyView(h, model, timeZone))
    );
};
