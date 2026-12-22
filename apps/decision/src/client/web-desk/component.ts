import { PersonTap } from "@rat-stack/decision-domain/values";
import { Clock, Option, Stream } from "effect";
import { Subscription } from "effect/ui";
import { Html } from "effect/ui/html";

import { PersonAction } from "./desk-server.ts";
import { answerFrom, draftFor } from "./draft.ts";
import { HashGuard } from "./hash-guard.ts";
import { inboxMessages } from "./inbox-sync.ts";
import { findCard, undoLeftMs } from "./inbox.ts";
import type { Card } from "./inbox.ts";
import { DeskMessage } from "./message.ts";
import { DeskModel, DeskProps, initialDesk } from "./model.ts";
import { SendAction, sentActionOf } from "./send-action.ts";
import { SnoozeCard } from "./snooze-card.ts";
import {
  editDraft,
  isIdle,
  receiveFrame,
  settleAction,
  startSending,
} from "./transitions.ts";
import { deskView } from "./view.ts";

const clock = Subscription.make(
  "clock",
  Stream.tick("250 millis").pipe(
    Stream.mapEffect(() => Clock.currentTimeMillis),
    Stream.map((at) => DeskMessage.Ticked({ at }))
  )
);

const inboxLink = Subscription.make("inbox", inboxMessages);

export const WebDesk = Html.component({
  name: "WebDesk",
  props: DeskProps,
  model: DeskModel,
  message: DeskMessage,
}).make({
  init: () => initialDesk,
  subscriptions: ({ model }) => [
    inboxLink,
    model.inbox.cards.some((card) => undoLeftMs(card, model.now) > 0) && clock,
  ],
  update: ($, message) => {
    const { model, props } = $;
    const unchanged = () => $.set(model);

    const withCard = <A>(id: string, onCard: (card: Card) => A) =>
      Option.match(findCard(model.inbox, id), {
        onNone: unchanged,
        onSome: onCard,
      });

    const send = (id: string, action: typeof PersonAction.Type) =>
      isIdle(model, id)
        ? $.set(startSending(model, id, sentActionOf(action))).run(
            SendAction.make({ id, action })
          )
        : unchanged();

    return DeskMessage.match(message, {
      OpenedLink: () => $.evolve({ link: "open" }),
      LostLink: () => $.evolve({ link: "lost" }),
      LostSignIn: () => $.evolve({ link: "signedOut" }),
      ReceivedFrame: ({ at, frame }) => $.set(receiveFrame(model, frame, at)),
      Ticked: ({ at }) => $.evolve({ now: at }),
      ChoseTab: ({ tab }) =>
        $.set({ ...model, tab, notices: {}, announcement: null }),
      ChoseOption: ({ id, value }) =>
        withCard(id, (card) =>
          $.set(editDraft(model, card, () => ({ choice: value })))
        ),
      ChoseRowOption: ({ id, row, value }) =>
        withCard(id, (card) =>
          $.set(
            editDraft(model, card, ({ rows }) => ({
              rows: { ...rows, [row]: value },
            }))
          )
        ),
      TypedNote: ({ id, note }) =>
        withCard(id, (card) => $.set(editDraft(model, card, () => ({ note })))),
      TickedGuard: ({ checked, id }) =>
        withCard(id, (card) => {
          const next = $.set(
            editDraft(model, card, () => ({
              readTicked: checked,
              guardSeen: null,
            }))
          );

          return checked && card.guard !== undefined
            ? next.run(
                HashGuard.make({
                  id,
                  contentDigest: card.contentDigest,
                  specifics: card.guard.specifics,
                })
              )
            : next;
        }),
      HashedGuard: ({ contentDigest, id, specificsHash }) => {
        const draft = model.drafts[id];

        return draft?.contentDigest === contentDigest && draft.readTicked
          ? $.set({
              ...model,
              drafts: {
                ...model.drafts,
                [id]: { ...draft, guardSeen: specificsHash },
              },
            })
          : unchanged();
      },
      ClickedConfirm: ({ id }) =>
        withCard(id, (card) =>
          Option.match(
            answerFrom(card, draftFor(model.drafts, card), props.session),
            {
              onNone: unchanged,
              onSome: (answer) =>
                send(
                  id,
                  PersonAction.cases.SubmitDecision.make({
                    ...answer,
                    provenance: PersonTap.make({
                      surface: "web-desk",
                      receiptId: answer.submissionKey,
                    }),
                  })
                ),
            }
          )
        ),
      ClickedUndo: ({ id }) =>
        withCard(id, ({ answer }) =>
          answer === undefined
            ? unchanged()
            : send(
                id,
                PersonAction.cases.UndoDecision.make({
                  submissionKey: answer.submissionKey,
                })
              )
        ),
      ClickedAcknowledge: ({ id }) =>
        send(id, PersonAction.cases.AckBulletin.make({})),
      ChoseSnooze: ({ id, option }) =>
        isIdle(model, id)
          ? $.set(startSending(model, id, "snooze")).run(
              SnoozeCard.make({ id, option, timeZone: props.timeZone })
            )
          : unchanged(),
      ChoseBucket: ({ bucket, id }) =>
        send(id, PersonAction.cases.RetierDecision.make({ bucket })),
      SettledAction: ({ action, at, id, outcome }) =>
        $.set(settleAction(model, { action, id, outcome }, at)),
    });
  },
  view: (h, model) => deskView(h, model, h.props.timeZone),
});
