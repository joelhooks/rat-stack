import { choiceKey, NoteAuthor } from "@rat-stack/decision-domain/values";
import { Option } from "effect";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import {
  bucketLabels,
  emptyCopy,
  missingCopy,
  needLabels,
  snoozeLabels,
  stageLabels,
  stepLabels,
  tabLabels,
  timeLabel,
} from "./copy.ts";
import { draftFor, missingFrom } from "./draft.ts";
import type { DraftValue } from "./draft.ts";
import {
  answeredCards,
  attentionCount,
  cardsInBucket,
  snoozedInBucket,
  Tab,
  undoLeftMs,
  unreadNews,
} from "./inbox.ts";
import type { Bucket, Bulletin, Card } from "./inbox.ts";
import { DeskMessage } from "./message.ts";
import type { DeskModelValue } from "./model.ts";
import { SnoozeOption } from "./snooze.ts";

type Message = typeof DeskMessage.Type;

type DeskHtml = Html.H<Message>;

type DeskNode = View.Children<Message, never>[number];

type DeskNodes = readonly DeskNode[];

type Options = Card["choices"];

interface Page {
  readonly h: DeskHtml;
  readonly model: DeskModelValue;
  readonly timeZone: string;
}

const buckets = ["urgent", "waiting", "someday"] as const;

const tabsView = ({ h, model }: Page) =>
  h.nav
    .class("tabs")
    .attr("aria-label", "Inbox")
    .children(
      Tab.literals.map((tab) =>
        h.button
          .key(tab)
          .class("tab")
          .attrs({
            type: "button",
            "aria-current": model.tab === tab ? "page" : "false",
          })
          .on("click", DeskMessage.ChoseTab({ tab }))
          .children(
            tabLabels[tab],
            Option.match(attentionCount(model.inbox, tab), {
              onNone: () => null,
              onSome: (count) =>
                h.span
                  .class("count")
                  .attr("aria-label", `${String(count)} open`)
                  .children(String(count)),
            })
          )
      )
    );

const linkCopy = {
  connecting: null,
  open: null,
  lost: "Reconnecting. This list may be out of date.",
  signedOut: "You're signed out.",
} as const;

const linkView = ({ h, model }: Page) => {
  const text = linkCopy[model.link];

  return (
    text !== null &&
    h.p
      .key("link")
      .class("banner")
      .attr("role", "status")
      .children(
        text,
        model.link === "signedOut" &&
          h.a.attr("href", "/").children("Sign in again")
      )
  );
};

const factsView = (h: DeskHtml, { facts, why }: Card): DeskNodes => [
  facts !== undefined &&
    facts.length > 0 &&
    h.dl
      .key("facts")
      .class("facts")
      .children(
        facts.map(({ k, v }, index) =>
          h.div
            .key(`${String(index)}:${k}`)
            .children(h.dt.children(k), h.dd.children(v))
        )
      ),
  why !== undefined && h.p.key("why").class("prose").children(why),
];

const contextView = ({ h }: Page, card: Card): DeskNode => {
  const { autoExpandContext, facts, why } = card;

  if ((facts === undefined || facts.length === 0) && why === undefined) {
    return null;
  }

  const details = h.details.key("context").class("context");

  return (
    autoExpandContext === true ? details.attr("open", "") : details
  ).children(h.summary.children("Background"), factsView(h, card));
};

const authorLabel = NoteAuthor.match({
  Switchboard: () => "Switchboard",
  SideChatAgent: () => "Side chat",
});

const notesView = (
  { h, timeZone }: Page,
  { notes, personNotes = [] }: Card
): DeskNode =>
  (notes.length > 0 || personNotes.length > 0) &&
  h.ul
    .key("notes")
    .class("notes")
    .attr("aria-label", "Notes")
    .children(
      [...notes, ...personNotes]
        .toSorted((a, b) => a.at - b.at)
        .map((note, index) => {
          const { at, body } = note;
          const label = "author" in note ? authorLabel(note.author) : "You";

          return h.li
            .key(`${String(index)}:${String(at)}`)
            .children(
              h.p
                .class("meta")
                .children(`${label}, ${timeLabel(at, timeZone)}`),
              h.p.class("prose").children(body)
            );
        })
    );

const cardHead = ({ h }: Page, card: Card) =>
  h.header
    .key("head")
    .children(
      h.h2.children(card.title),
      h.p.class("summary").children(card.statusSummary),
      h.p
        .class("meta")
        .children(`${needLabels[card.need]}, asked by ${card.ownerDesk}`)
    );

const noticeView = ({ h, model }: Page, id: string): DeskNode => {
  const notice = model.notices[id];

  return (
    notice !== undefined &&
    h.p.key("notice").class("notice").attr("role", "alert").children(notice)
  );
};

interface PickerProps {
  readonly name: string;
  readonly legend: string;
  readonly options: Options;
  readonly suggest: string | undefined;
  readonly picked: string | null;
  readonly disabled: boolean;
  readonly onPick: (value: string) => Message;
}

const pickerView = (
  h: DeskHtml,
  { disabled, legend, name, onPick, options, picked, suggest }: PickerProps
) =>
  h.fieldset
    .key(name)
    .class("picker")
    .disabled(disabled)
    .children(
      h.legend.children(legend),
      options.map(({ label, then: consequence, value }) =>
        h.label
          .key(value)
          .class("option")
          .children(
            h.input
              .attrs({ type: "radio", name, value })
              .checked(picked === value)
              .on("change", onPick(value)),
            h.span
              .class("option-text")
              .children(
                h.span
                  .class("option-label")
                  .children(
                    label,
                    suggest === value &&
                      h.span.class("pill").children("Suggested")
                  ),
                consequence !== undefined &&
                  h.span.class("consequence").children(consequence)
              )
          )
      )
    );

const pickersView = (
  { h }: Page,
  card: Card,
  draft: DraftValue,
  disabled: boolean
): DeskNodes => [
  pickerView(h, {
    name: `choice:${card.id}`,
    legend: "Your answer",
    options: card.choices,
    suggest: card.suggest,
    picked: draft.choice,
    disabled,
    onPick: (value) => DeskMessage.ChoseOption({ id: card.id, value }),
  }),
  ...(card.rows ?? []).map(({ key, label, options, suggest }) =>
    pickerView(h, {
      name: `row:${card.id}:${key}`,
      legend: label,
      options,
      suggest,
      picked: draft.rows[key] ?? null,
      disabled,
      onPick: (value) =>
        DeskMessage.ChoseRowOption({ id: card.id, row: key, value }),
    })
  ),
];

const guardView = (
  { h }: Page,
  { guard, id }: Card,
  draft: DraftValue,
  disabled: boolean
): DeskNode =>
  guard !== undefined &&
  h.div
    .key("guard")
    .class("guard")
    .children(
      h.blockquote.children(guard.specifics),
      h.label.class("option").children(
        h.input
          .attr("type", "checkbox")
          .disabled(disabled)
          .checked(draft.readTicked)
          .on("change", ({ checked }) =>
            DeskMessage.TickedGuard({ id, checked })
          ),
        h.span.children("I read the exact text above")
      )
    );

const deferView = ({ h }: Page, card: Card, disabled: boolean) =>
  h.details
    .key("defer")
    .class("defer")
    .children(
      h.summary.children("Later or move"),
      h.div
        .class("actions")
        .attrs({ role: "group", "aria-label": "Snooze until" })
        .children(
          SnoozeOption.literals.map((option) =>
            h.button
              .key(option)
              .attr("type", "button")
              .disabled(disabled)
              .on("click", DeskMessage.ChoseSnooze({ id: card.id, option }))
              .children(snoozeLabels[option])
          )
        ),
      h.div
        .class("actions")
        .attrs({ role: "group", "aria-label": "Move to" })
        .children(
          buckets.map(
            (bucket) =>
              bucket !== card.bucket &&
              h.button
                .key(bucket)
                .attr("type", "button")
                .disabled(disabled)
                .on("click", DeskMessage.ChoseBucket({ id: card.id, bucket }))
                .children(`Move to ${bucketLabels[bucket]}`)
          )
        )
    );

const snoozeLine = ({ h, timeZone }: Page, card: Card): DeskNode =>
  card.state === "snoozed" &&
  card.snoozedUntil !== undefined &&
  h.p
    .key("snoozed")
    .class("meta")
    .children(
      card.snoozeReason === "investigating"
        ? `A side chat is looking into this. Back by ${timeLabel(card.snoozedUntil, timeZone)}.`
        : `Back ${timeLabel(card.snoozedUntil, timeZone)}.`
    );

const questionCard = (page: Page, card: Card) => {
  const { h, model } = page;
  const { id } = card;
  const draft = draftFor(model.drafts, card);
  const missing = missingFrom(card, draft);
  const busy = model.sending[id] !== undefined;
  const hintId = `hint:${id}`;

  return h.li.key(id).children(
    h.article
      .class("card")
      .attr("aria-label", card.title)
      .children(
        cardHead(page, card),
        noticeView(page, id),
        snoozeLine(page, card),
        contextView(page, card),
        notesView(page, card),
        pickersView(page, card, draft, busy),
        guardView(page, card, draft, busy),
        h.label
          .key("note")
          .class("note")
          .children(
            "Note (optional)",
            h.textarea
              .attrs({ rows: "2", maxlength: "4000" })
              .disabled(busy)
              .value(draft.note)
              .on("input", ({ value }) =>
                DeskMessage.TypedNote({ id, note: value })
              )
          ),
        h.div
          .key("confirm")
          .class("confirm")
          .children(
            h.button
              .class("primary")
              .attrs({ type: "button", "aria-describedby": hintId })
              .disabled(busy || Option.isSome(missing))
              .on("click", DeskMessage.ClickedConfirm({ id }))
              .children(
                model.sending[id] === "submit" ? "Sending…" : "Confirm"
              ),
            h.p
              .class("meta")
              .attr("id", hintId)
              .children(
                Option.match(missing, {
                  onNone: () => "",
                  onSome: missingCopy,
                })
              )
          ),
        deferView(page, card, busy)
      )
  );
};

const progressView = ({ h }: Page, { progress }: Card): DeskNodes =>
  progress === undefined
    ? []
    : [
        h.p
          .key("stage")
          .class("stage")
          .attr("data-stage", progress.stage)
          .children(stageLabels[progress.stage]),
        progress.steps !== undefined &&
          h.ol
            .key("steps")
            .class("steps")
            .children(
              progress.steps.map(({ key, label, stage }) =>
                h.li
                  .key(key)
                  .attr("data-stage", stage)
                  .children(
                    h.span.children(label),
                    h.span.class("meta").children(stepLabels[stage])
                  )
              )
            ),
      ];

const answerView = (
  { h, timeZone }: Page,
  { answer, rows }: Card
): DeskNodes => {
  if (answer === undefined) {
    return [];
  }

  const chosen = answer.values[choiceKey];

  return [
    h.p
      .key("answer")
      .class("answer")
      .attr("role", "status")
      .children(
        h.strong.children(chosen?.receiptLabel ?? chosen?.label ?? "Answered"),
        ` ${timeLabel(answer.submittedAt, timeZone)}`
      ),
    rows !== undefined &&
      h.dl
        .key("answered-rows")
        .class("facts")
        .children(
          rows.map(({ key, label }) =>
            h.div
              .key(key)
              .children(
                h.dt.children(label),
                h.dd.children(answer.rows?.[key]?.label ?? "No answer")
              )
          )
        ),
    answer.note !== undefined &&
      h.p.key("answer-note").class("prose").children(answer.note),
  ];
};

const undoView = ({ h, model }: Page, card: Card): DeskNode => {
  const left = undoLeftMs(card, model.now);

  return (
    left > 0 &&
    h.button
      .key("undo")
      .attr("type", "button")
      .disabled(model.sending[card.id] !== undefined)
      .on("click", DeskMessage.ClickedUndo({ id: card.id }))
      .children(`Undo (${String(Math.ceil(left / 1000))}s)`)
  );
};

const answeredCard = (page: Page, card: Card) =>
  page.h.li
    .key(card.id)
    .children(
      page.h.article
        .class("card")
        .attr("aria-label", card.title)
        .children(
          cardHead(page, card),
          noticeView(page, card.id),
          answerView(page, card),
          undoView(page, card),
          progressView(page, card),
          contextView(page, card),
          notesView(page, card)
        )
    );

const bulletinView = (
  page: Page,
  { body, headline, id, ownerDesk, postedAt }: Bulletin
) => {
  const { h, model, timeZone } = page;

  return h.li.key(id).children(
    h.article
      .class("card")
      .attr("aria-label", headline)
      .children(
        h.header
          .key("head")
          .children(
            h.h2.children(headline),
            h.p
              .class("meta")
              .children(`From ${ownerDesk}, ${timeLabel(postedAt, timeZone)}`)
          ),
        noticeView(page, id),
        h.p.key("body").class("prose").children(body),
        h.button
          .key("acknowledge")
          .attr("type", "button")
          .disabled(model.sending[id] !== undefined)
          .on("click", DeskMessage.ClickedAcknowledge({ id }))
          .children("Got it")
      )
  );
};

const cardView = (page: Page, card: Card) =>
  card.state === "answered"
    ? answeredCard(page, card)
    : questionCard(page, card);

const listView = ({ h, model }: Page, items: DeskNodes) =>
  items.length === 0
    ? h.p.key("empty").class("empty").children(emptyCopy[model.tab])
    : h.ul.key("list").class("cards").children(items);

const bucketView = (page: Page, bucket: Bucket): DeskNodes => {
  const { h, model } = page;
  const { inbox, notices, now } = model;
  const snoozed = snoozedInBucket(inbox, bucket);

  return [
    listView(
      page,
      cardsInBucket(inbox, bucket, now, notices).map((card) =>
        cardView(page, card)
      )
    ),
    snoozed.length > 0 &&
      h.details
        .key("snoozed")
        .class("snoozed")
        .children(
          h.summary.children(`Snoozed (${String(snoozed.length)})`),
          h.ul
            .class("cards")
            .children(snoozed.map((card) => questionCard(page, card)))
        ),
  ];
};

const tabView = (page: Page): DeskNodes => {
  const { inbox, tab } = page.model;

  if (tab === "answered") {
    return [
      listView(
        page,
        answeredCards(inbox).map((card) => answeredCard(page, card))
      ),
    ];
  }

  return tab === "news"
    ? [
        listView(
          page,
          unreadNews(inbox).map((bulletin) => bulletinView(page, bulletin))
        ),
      ]
    : bucketView(page, tab);
};

export const deskView = (
  h: DeskHtml,
  model: DeskModelValue,
  timeZone: string
) => {
  const page = { h, model, timeZone };

  return h.div.class("desk").children(
    h.header
      .key("top")
      .class("top")
      .children(h.h1.children("Decisions"), tabsView(page)),
    linkView(page),
    model.announcement !== null &&
      h.p
        .key("announcement")
        .class("banner")
        .attr("role", "status")
        .children(model.announcement),
    h.main
      .key(model.tab)
      .attr("aria-label", tabLabels[model.tab])
      .children(
        model.loaded
          ? tabView(page)
          : h.p
              .key("loading")
              .class("empty")
              .attr("role", "status")
              .children(
                model.link === "connecting" || model.link === "open"
                  ? "Loading your inbox…"
                  : "Your inbox hasn't loaded yet."
              )
      )
  );
};
