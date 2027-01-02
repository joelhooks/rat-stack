import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { shownToPerson } from "./authority.ts";
import type { BulletinEvent } from "./bulletin-state.ts";
import type { DecisionCardEvent } from "./card-state.ts";
import { countInbox } from "./inbox.ts";
import {
  BulletinRecord,
  CardRecord,
  DecisionId,
  InboxCounts,
} from "./values.ts";

export const StreamCursor = Schema.Natural.annotate({
  description: "Rises with every frame. Send the last one back as since.",
});

export const InboxEventName = Schema.Literals([
  "AnswerReleased",
  "BulletinAcknowledged",
  "BulletinPosted",
  "DecisionAnnotated",
  "DecisionAnswered",
  "DecisionClosed",
  "DecisionOpened",
  "DecisionRetiered",
  "DecisionSnoozed",
  "DecisionTriaged",
  "DecisionUndone",
  "DecisionWoken",
  "InvestigationStarted",
  "ProgressReported",
  "SnoozeExpired",
]);

export const InboxStreamFrame = Schema.TaggedUnion({
  SnapshotResync: {
    cursor: StreamCursor,
    records: Schema.Array(CardRecord),
    bulletins: Schema.Array(BulletinRecord),
    counts: InboxCounts,
  },
  InboxChanged: {
    cursor: StreamCursor,
    event: InboxEventName,
    record: Schema.optional(CardRecord),
    bulletin: Schema.optional(BulletinRecord),
    deletedId: Schema.optional(DecisionId).annotate({
      description: "A card that closed. Drop it from the list.",
    }),
    counts: InboxCounts,
  },
});

type Frame = typeof InboxStreamFrame.Type;

type Card = typeof CardRecord.Type;

const isInboxEvent = Schema.is(InboxEventName);

export const needsResync = (
  since: number | undefined,
  oldestRetained: number,
  newest: number
) =>
  since === undefined ||
  since === 0 ||
  since < oldestRetained - 1 ||
  since > newest;

export const resyncFrame = (
  cursor: number,
  cards: readonly Card[],
  bulletins: readonly (typeof BulletinRecord.Type)[]
): Frame => {
  const shown = cards.filter(shownToPerson);

  return InboxStreamFrame.cases.SnapshotResync.make({
    cursor,
    records: shown.filter(({ state }) => state !== "closed"),
    bulletins: bulletins.filter(
      ({ acknowledgedAt }) => acknowledgedAt === undefined
    ),
    counts: countInbox(shown),
  });
};

export const liveCardEvent = (name: DecisionCardEvent["_tag"]) => {
  if (name === "SideChatTied") {
    return null;
  }

  return name === "DecisionNoted" ? "DecisionAnnotated" : name;
};

export const cardFrame = (
  cursor: number,
  name: DecisionCardEvent["_tag"],
  record: Card,
  counts: typeof InboxCounts.Type
): Option.Option<Frame> => {
  const event = liveCardEvent(name);

  if (!shownToPerson(record) || !isInboxEvent(event)) {
    return Option.none();
  }

  return Option.some(
    InboxStreamFrame.cases.InboxChanged.make(
      record.state === "closed"
        ? { cursor, event, deletedId: record.id, counts }
        : { cursor, event, record, counts }
    )
  );
};

export const bulletinFrame = (
  cursor: number,
  event: BulletinEvent["_tag"],
  bulletin: typeof BulletinRecord.Type,
  counts: typeof InboxCounts.Type
): Frame =>
  InboxStreamFrame.cases.InboxChanged.make({ cursor, event, bulletin, counts });
