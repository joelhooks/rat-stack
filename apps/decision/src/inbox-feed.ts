import type { InboxUnavailable } from "@rat-stack/decision-domain/inbox-unavailable.rejection";
import { BulletinRecord, CardRecord } from "@rat-stack/decision-domain/values";
import { Context, Schema } from "effect";
import type { Effect } from "effect";

const position = {
  stream: Schema.NonEmptyString,
  seq: Schema.Natural,
};

const CardEventName = Schema.Literals([
  "AnswerReleased",
  "DecisionAnnotated",
  "DecisionAnswered",
  "DecisionClosed",
  "DecisionOpened",
  "DecisionProposed",
  "DecisionRetiered",
  "DecisionSnoozed",
  "DecisionTriaged",
  "DecisionUndone",
  "DecisionWoken",
  "InvestigationStarted",
  "ProgressReported",
  "SnoozeExpired",
]);

const BulletinEventName = Schema.Literals([
  "BulletinAcknowledged",
  "BulletinPosted",
]);

export const InboxChange = Schema.TaggedUnion({
  Card: { ...position, event: CardEventName, record: CardRecord },
  Bulletin: { ...position, event: BulletinEventName, bulletin: BulletinRecord },
});

export type InboxChangeValue = typeof InboxChange.Type;

export interface InboxFeedService {
  readonly publish: (
    changes: readonly InboxChangeValue[]
  ) => Effect.Effect<void, InboxUnavailable>;
}

export class InboxFeed extends Context.Service<InboxFeed, InboxFeedService>()(
  "@rat-stack/decision-server/inbox-feed/InboxFeed"
) {}
