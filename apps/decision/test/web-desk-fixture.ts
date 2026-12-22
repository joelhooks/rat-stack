import {
  choicesHash,
  contentDigest,
  specificsHash,
} from "@rat-stack/decision-domain/digest";
import { InboxStreamFrame } from "@rat-stack/decision-domain/inbox-stream";
import {
  BulletinRecord,
  CardRecord,
  PersonTap,
} from "@rat-stack/decision-domain/values";
import { Effect, Schema } from "effect";

import type { Bulletin, Card } from "../src/client/web-desk/inbox.ts";

const decodeCard = Schema.decodeUnknownEffect(CardRecord);

const plain = {
  title: "Send the synthetic digest",
  statusSummary: "The draft is ready.",
  choices: [
    { value: "approve", label: "Approve", receiptLabel: "Approved" },
    { value: "decline", label: "Decline" },
  ],
} as const satisfies Partial<Card>;

export const makeCard = Effect.fnUntraced(function* makeCard(
  id: string,
  changes: Partial<Card> = {}
) {
  const content = { ...plain, ...changes };

  return yield* decodeCard({
    id,
    state: "open",
    lifecycle: "open",
    personBucketPin: false,
    notes: [],
    receipts: [],
    createdAt: 1000,
    openedAt: 1000,
    updatedAt: 1000,
    bucket: "urgent",
    need: "approval",
    ownerDesk: "press",
    undoForMs: 10_000,
    cardRevision: 0,
    contentDigest: yield* contentDigest(content),
    choicesHash: yield* choicesHash(content.choices, content.rows),
    specificsHash:
      content.guard === undefined
        ? undefined
        : yield* specificsHash(content.guard),
    ...content,
  });
});

export const answeredCard = Effect.fnUntraced(function* answeredCard(
  id: string,
  executableAt: number,
  changes: Partial<Card> = {}
) {
  const card = yield* makeCard(id, changes);

  return yield* decodeCard({
    ...card,
    state: "answered",
    lifecycle: "submitted",
    answer: {
      values: { choice: plain.choices[0] },
      contentDigest: card.contentDigest,
      provenance: PersonTap.make({ surface: "web-desk", receiptId: "tap-1" }),
      submissionKey: "tap-1",
      submittedAt: 2000,
      executableAt,
      cardId: id,
      cardRevision: 0,
      answeredBy: "owner@example.test",
    },
    ...changes,
  });
});

export const bulletin = (
  id: string,
  changes: Partial<Bulletin> = {}
): Bulletin =>
  BulletinRecord.make({
    id: BulletinRecord.fields.id.make(id),
    bucket: "waiting",
    headline: "Synthetic news",
    body: "The synthetic run finished.",
    ownerDesk: "press",
    postedAt: 1000,
    ...changes,
  });

export const counts = { urgent: 0, waiting: 0, someday: 0 };

export const snapshot = (
  cursor: number,
  records: readonly Card[],
  bulletins: readonly Bulletin[] = [],
  urgent = records.filter(
    ({ bucket, state }) => bucket === "urgent" && state === "open"
  ).length
) =>
  InboxStreamFrame.cases.SnapshotResync.make({
    cursor,
    records,
    bulletins,
    counts: { ...counts, urgent },
  });
