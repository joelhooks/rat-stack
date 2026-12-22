import { Option } from "effect";

import { changedCopy, closedCopy, outcomeCopy } from "./copy.ts";
import { Outcome } from "./desk-server.ts";
import type { OutcomeValue } from "./desk-server.ts";
import { draftFor, hasPicks } from "./draft.ts";
import type { DraftValue } from "./draft.ts";
import { applyFrame, applyReply, dropBulletin, findCard } from "./inbox.ts";
import type { Card, Frame } from "./inbox.ts";
import type { SentAction } from "./message.ts";
import type { DeskModelValue } from "./model.ts";

type Action = typeof SentAction.Type;

const omit = <A>(
  record: Readonly<Record<string, A>>,
  ...removed: readonly string[]
) =>
  Object.fromEntries(
    Object.entries(record).filter(([key]) => !removed.includes(key))
  );

export const editDraft = (
  model: DeskModelValue,
  card: Card,
  edit: (draft: DraftValue) => Partial<DraftValue>
): DeskModelValue => {
  const draft = draftFor(model.drafts, card);
  const attempts = model.attempts + 1;

  return {
    ...model,
    attempts,
    drafts: {
      ...model.drafts,
      [card.id]: { ...draft, ...edit(draft), attempt: attempts },
    },
    notices: omit(model.notices, card.id),
  };
};

export const receiveFrame = (
  model: DeskModelValue,
  frame: Frame,
  now: number
): DeskModelValue => {
  const inbox = applyFrame(model.inbox, frame);

  const started = Object.entries(model.drafts).filter(([, draft]) =>
    hasPicks(draft)
  );

  const removed = started.flatMap(([id]) =>
    Option.isNone(findCard(inbox, id))
      ? Option.toArray(findCard(model.inbox, id))
      : []
  );

  const changed = started.flatMap(([id, draft]) =>
    Option.exists(
      findCard(inbox, id),
      ({ contentDigest }) => contentDigest !== draft.contentDigest
    )
      ? [[id, changedCopy] as const]
      : []
  );

  const [closed] = removed;

  return {
    ...model,
    loaded: true,
    inbox,
    now,
    drafts: omit(model.drafts, ...removed.map(({ id }) => id)),
    notices: { ...model.notices, ...Object.fromEntries(changed) },
    announcement:
      closed === undefined ? model.announcement : closedCopy(closed.title),
  };
};

export const isIdle = ({ sending }: DeskModelValue, id: string) =>
  sending[id] === undefined;

export const startSending = (
  model: DeskModelValue,
  id: string,
  action: Action
): DeskModelValue => ({
  ...model,
  sending: { ...model.sending, [id]: action },
  notices: omit(model.notices, id),
});

const recordOf = Outcome.match({
  CardSaved: ({ record }) => Option.some(record),
  BulletinSaved: () => Option.none<Card>(),
  Refused: ({ record }) => Option.fromNullOr(record),
  SignedOut: () => Option.none<Card>(),
  Unconfirmed: () => Option.none<Card>(),
});

const isSaved = Outcome.isAnyOf(["CardSaved", "BulletinSaved"]);

export const settleAction = (
  model: DeskModelValue,
  {
    action,
    id,
    outcome,
  }: {
    readonly action: Action;
    readonly id: string;
    readonly outcome: OutcomeValue;
  },
  now: number
): DeskModelValue => {
  const record = recordOf(outcome);

  const replied = Option.match(record, {
    onNone: () => model.inbox,
    onSome: (card) => applyReply(model.inbox, card),
  });

  const saved = isSaved(outcome);
  const closed = record.pipe(Option.filter(({ state }) => state === "closed"));
  const isAnswerDone = saved && (action === "submit" || action === "undo");
  const notice = Option.isSome(closed) ? null : outcomeCopy(outcome, action);

  return {
    ...model,
    inbox:
      saved && action === "acknowledge" ? dropBulletin(replied, id) : replied,
    now,
    link: Outcome.guards.SignedOut(outcome) ? "signedOut" : model.link,
    drafts:
      isAnswerDone || Option.isSome(closed)
        ? omit(model.drafts, id)
        : model.drafts,
    sending: omit(model.sending, id),
    notices:
      notice === null
        ? omit(model.notices, id)
        : { ...model.notices, [id]: notice },
    announcement: Option.match(closed, {
      onNone: () => model.announcement,
      onSome: ({ title }) => closedCopy(title),
    }),
  };
};
