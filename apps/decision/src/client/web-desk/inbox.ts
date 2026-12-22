import {
  InboxStreamFrame,
  StreamCursor,
} from "@rat-stack/decision-domain/inbox-stream";
import {
  BulletinRecord,
  CardRecord,
  InboxCounts,
} from "@rat-stack/decision-domain/values";
import { Option, Schema } from "effect";

export type Card = typeof CardRecord.Type;

export type Bulletin = typeof BulletinRecord.Type;

export type Frame = typeof InboxStreamFrame.Type;

export type Bucket = Card["bucket"];

export const Tab = Schema.Literals([
  "urgent",
  "waiting",
  "someday",
  "answered",
  "news",
]);

export const Inbox = Schema.Struct({
  cursor: StreamCursor,
  cards: Schema.Array(CardRecord),
  bulletins: Schema.Array(BulletinRecord),
  counts: InboxCounts,
});

export type InboxValue = typeof Inbox.Type;

export const emptyInbox: InboxValue = {
  cursor: 0,
  cards: [],
  bulletins: [],
  counts: { urgent: 0, waiting: 0, someday: 0 },
};

type Place = "apply" | "gap" | "repeat";

const placeCursor = (seen: number, cursor: number): Place => {
  if (cursor <= seen) {
    return "repeat";
  }

  return cursor === seen + 1 ? "apply" : "gap";
};

export const placeFrame = (seen: number, frame: Frame): Place =>
  InboxStreamFrame.match(frame, {
    SnapshotResync: (): Place => "apply",
    InboxChanged: ({ cursor }) => placeCursor(seen, cursor),
  });

const withRecord = <A extends { readonly id: string }>(
  records: readonly A[],
  record: A
) =>
  records.some(({ id }) => id === record.id)
    ? records.map((entry) => (entry.id === record.id ? record : entry))
    : [...records, record];

const without = <A extends { readonly id: string }>(
  records: readonly A[],
  removed: string
) => records.filter(({ id }) => id !== removed);

const placeCard = (cards: readonly Card[], card: Card) =>
  card.state === "closed" ? without(cards, card.id) : withRecord(cards, card);

const placeBulletin = (bulletins: readonly Bulletin[], bulletin: Bulletin) =>
  bulletin.acknowledgedAt === undefined
    ? withRecord(bulletins, bulletin)
    : without(bulletins, bulletin.id);

export const applyFrame = (inbox: InboxValue, frame: Frame): InboxValue =>
  placeFrame(inbox.cursor, frame) === "apply"
    ? InboxStreamFrame.match(frame, {
        SnapshotResync: ({ bulletins, counts, cursor, records }) => ({
          cursor,
          cards: records,
          bulletins,
          counts,
        }),
        InboxChanged: ({ bulletin, counts, cursor, deletedId, record }) => {
          const kept =
            deletedId === undefined
              ? inbox.cards
              : without(inbox.cards, deletedId);

          return {
            cursor,
            cards: record === undefined ? kept : placeCard(kept, record),
            bulletins:
              bulletin === undefined
                ? inbox.bulletins
                : placeBulletin(inbox.bulletins, bulletin),
            counts,
          };
        },
      })
    : inbox;

export const findCard = (inbox: InboxValue, cardId: string) =>
  Option.fromUndefinedOr(inbox.cards.find(({ id }) => id === cardId));

export const applyReply = (inbox: InboxValue, record: Card): InboxValue => {
  const isStale = inbox.cards.some(
    ({ id, updatedAt }) => id === record.id && updatedAt > record.updatedAt
  );

  return isStale ? inbox : { ...inbox, cards: placeCard(inbox.cards, record) };
};

export const dropBulletin = (
  inbox: InboxValue,
  bulletinId: string
): InboxValue => ({
  ...inbox,
  bulletins: without(inbox.bulletins, bulletinId),
});

export const undoLeftMs = (
  { answer, releasedAt, state }: Card,
  now: number
): number =>
  state === "answered" && answer !== undefined && releasedAt === undefined
    ? Math.max(0, answer.executableAt - now)
    : 0;

const askedAt = ({ createdAt, openedAt }: Card) => openedAt ?? createdAt;

const answeredAt = ({ answer, updatedAt }: Card) =>
  answer?.submittedAt ?? updatedAt;

export const cardsInBucket = (
  { cards }: InboxValue,
  bucket: Bucket,
  now: number,
  pinned: Readonly<Record<string, string>> = {}
) =>
  cards
    .filter(
      (card) =>
        card.bucket === bucket &&
        (card.state === "open" ||
          (card.state === "answered" &&
            (undoLeftMs(card, now) > 0 || pinned[card.id] !== undefined)))
    )
    .toSorted((left, right) => askedAt(left) - askedAt(right));

export const snoozedInBucket = ({ cards }: InboxValue, bucket: Bucket) =>
  cards
    .filter((card) => card.state === "snoozed" && card.bucket === bucket)
    .toSorted(
      (left, right) => (left.snoozedUntil ?? 0) - (right.snoozedUntil ?? 0)
    );

export const answeredCards = ({ cards }: InboxValue) =>
  cards
    .filter(({ state }) => state === "answered")
    .toSorted((left, right) => answeredAt(right) - answeredAt(left));

export const unreadNews = ({ bulletins }: InboxValue) =>
  bulletins
    .filter(({ acknowledgedAt }) => acknowledgedAt === undefined)
    .toSorted((left, right) => right.postedAt - left.postedAt);

export const attentionCount = (
  { counts }: InboxValue,
  tab: typeof Tab.Type
): Option.Option<number> =>
  tab === "urgent" && counts.urgent > 0
    ? Option.some(counts.urgent)
    : Option.none();
