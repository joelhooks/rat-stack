import type * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { shownToPerson } from "./authority.ts";
import { Bucket } from "./values.ts";
import type { BulletinRecord, CardRecord, InboxCounts } from "./values.ts";

type Card = typeof CardRecord.Type;

type Bulletin = typeof BulletinRecord.Type;

export const InboxView = Schema.Literals(["open", "snoozed", "answered"]);

export const InboxFilter = Schema.Struct({
  bucket: Schema.optional(Bucket),
  view: Schema.optional(InboxView).annotate({
    description: "Defaults to open. A proposal is never listed here.",
  }),
});

export const BulletinFilter = Schema.Struct({
  acknowledged: Schema.optional(Schema.Boolean).annotate({
    description: "Defaults to false, which lists unread bulletins",
  }),
});

export const inboxTake = { default: 50, max: 200 };

const rank = { urgent: 0, waiting: 1, someday: 2 } as const satisfies Record<
  typeof Bucket.Type,
  number
>;

const position = ({ bucket, id }: Pick<Card, "bucket" | "id">, since: number) =>
  `${rank[bucket]}:${String(since).padStart(16, "0")}:${id}`;

export const cardPosition = (card: Card) =>
  position(card, card.openedAt ?? card.createdAt);

export const bulletinPosition = (bulletin: Bulletin) =>
  position(bulletin, bulletin.postedAt);

const pageOf = <A>(
  entries: readonly A[],
  positionOf: (entry: A) => string,
  { after, take }: Domain.Query.PageRequest
): Domain.Query.Page<A> => {
  const remaining = entries
    .filter((entry) => after === undefined || positionOf(entry) > after)
    .toSorted((left, right) => (positionOf(left) < positionOf(right) ? -1 : 1));

  const page = remaining.slice(0, take);
  const last = page.at(-1);

  return {
    entries: page,
    cursor:
      last === undefined || page.length === remaining.length
        ? null
        : positionOf(last),
  };
};

export const inboxPage = (
  cards: readonly Card[],
  { bucket, view = "open" }: typeof InboxFilter.Type,
  desk: string | null,
  page: Domain.Query.PageRequest
) =>
  pageOf(
    cards.filter(
      (card) =>
        shownToPerson(card) &&
        card.state === view &&
        (bucket === undefined || card.bucket === bucket) &&
        (desk === null || card.ownerDesk === desk)
    ),
    cardPosition,
    page
  );

export const proposalPage = (
  cards: readonly Card[],
  desk: string | null,
  page: Domain.Query.PageRequest
) =>
  pageOf(
    cards.filter(
      (card) =>
        card.state === "proposed" && (desk === null || card.ownerDesk === desk)
    ),
    cardPosition,
    page
  );

export const bulletinPage = (
  bulletins: readonly Bulletin[],
  { acknowledged = false }: typeof BulletinFilter.Type,
  page: Domain.Query.PageRequest
) =>
  pageOf(
    bulletins.filter(
      ({ acknowledgedAt }) => (acknowledgedAt !== undefined) === acknowledged
    ),
    bulletinPosition,
    page
  );

export const countInbox = (
  cards: readonly Pick<Card, "bucket" | "state">[]
): typeof InboxCounts.Type => {
  const open = cards.filter(({ state }) => state === "open");

  const countOf = (wanted: typeof Bucket.Type) =>
    open.filter(({ bucket }) => bucket === wanted).length;

  return {
    urgent: countOf("urgent"),
    waiting: countOf("waiting"),
    someday: countOf("someday"),
  };
};
