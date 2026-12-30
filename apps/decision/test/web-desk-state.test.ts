import { expect, it } from "@effect/vitest";
import { InboxStreamFrame } from "@rat-stack/decision-domain/inbox-stream";
import {
  Bucket,
  CardState,
  DecisionId,
} from "@rat-stack/decision-domain/values";
import { Arbitrary, DateTime, Effect, Option, Schema } from "effect";

import { changedCopy } from "../src/client/web-desk/copy.ts";
import { answerFrom, draftFor } from "../src/client/web-desk/draft.ts";
import type { DraftValue } from "../src/client/web-desk/draft.ts";
import {
  answeredCards,
  applyFrame,
  attentionCount,
  cardsInBucket,
  emptyInbox,
  placeFrame,
  snoozedInBucket,
  Tab,
  undoLeftMs,
  unreadNews,
} from "../src/client/web-desk/inbox.ts";
import { initialDesk } from "../src/client/web-desk/model.ts";
import { snoozeUntil } from "../src/client/web-desk/snooze.ts";
import { receiveFrame } from "../src/client/web-desk/transitions.ts";
import {
  answeredCard,
  bulletin,
  counts,
  makeCard,
  snapshot,
} from "./web-desk-fixture.ts";

it.effect.prop(
  "shows each card in one place, and a proposal in none",
  {
    cards: Arbitrary.schema(
      Schema.Array(Schema.Struct({ bucket: Bucket, state: CardState }))
    ),
  },
  ({ cards }) =>
    Effect.gen(function* placement() {
      const records = yield* Effect.forEach(
        cards,
        ({ bucket, state }, index) =>
          makeCard(`card-${String(index)}`, { bucket, state }),
        { concurrency: 1 }
      );

      const inbox = applyFrame(emptyInbox, snapshot(1, records));

      const shown = [
        ...Bucket.literals.flatMap((bucket) => [
          ...cardsInBucket(inbox, bucket, 0),
          ...snoozedInBucket(inbox, bucket),
        ]),
        ...answeredCards(inbox),
      ].map(({ id }) => id);

      const expected = records.flatMap(({ id, state }) =>
        state === "proposed" || state === "closed" ? [] : [id]
      );

      expect(shown.toSorted()).toEqual(expected.toSorted());
    })
);

it.prop(
  "puts a number on Urgent alone, and only when something is urgent",
  {
    tab: Tab,
    urgent: Schema.Natural,
    waiting: Schema.Natural,
    someday: Schema.Natural,
  },
  ({ tab, ...sent }) => {
    const inbox = { ...emptyInbox, counts: sent };

    expect(Option.getOrNull(attentionCount(inbox, tab))).toBe(
      tab === "urgent" && sent.urgent > 0 ? sent.urgent : null
    );
  }
);

const changed = (cursor: number, urgent: number) =>
  InboxStreamFrame.cases.InboxChanged.make({
    cursor,
    event: "DecisionAnnotated",
    counts: { ...counts, urgent },
  });

it.prop(
  "applies only the next frame, drops repeats and calls a skip a gap",
  { seen: Schema.Natural, next: Schema.Natural },
  ({ next, seen }) => {
    const inbox = { ...emptyInbox, cursor: seen };
    const frame = changed(next, 7);
    const isNext = next === seen + 1;

    expect(placeFrame(seen, frame) === "apply").toBe(isNext);
    expect(placeFrame(seen, frame) === "gap").toBe(next > seen + 1);

    expect(applyFrame(inbox, frame)).toEqual(
      isNext
        ? { ...inbox, cursor: next, counts: { ...counts, urgent: 7 } }
        : inbox
    );
  }
);

it.effect("a snapshot replaces everything, even from a lower cursor", () =>
  Effect.gen(function* resync() {
    const before = applyFrame(
      emptyInbox,
      snapshot(9, [yield* makeCard("old")], [bulletin("old-news")])
    );

    const after = applyFrame(before, snapshot(2, [yield* makeCard("new")]));

    expect(after.cursor).toBe(2);
    expect(after.cards.map(({ id }) => id)).toEqual(["new"]);
    expect(after.bulletins).toEqual([]);
  })
);

it.effect("changes, closes and acknowledges in place", () =>
  Effect.gen(function* inPlace() {
    const card = yield* makeCard("card-1");
    const news = bulletin("news-1");
    const start = applyFrame(emptyInbox, snapshot(1, [card], [news]));

    const moved = applyFrame(
      start,
      InboxStreamFrame.cases.InboxChanged.make({
        cursor: 2,
        event: "DecisionRetiered",
        record: { ...card, bucket: "someday" },
        counts,
      })
    );

    expect(cardsInBucket(moved, "urgent", 0)).toEqual([]);
    expect(cardsInBucket(moved, "someday", 0)).toHaveLength(1);

    const read = applyFrame(
      moved,
      InboxStreamFrame.cases.InboxChanged.make({
        cursor: 3,
        event: "BulletinAcknowledged",
        bulletin: { ...news, acknowledgedAt: 5 },
        counts,
      })
    );

    expect(unreadNews(read)).toEqual([]);

    const closed = applyFrame(
      read,
      InboxStreamFrame.cases.InboxChanged.make({
        cursor: 4,
        event: "DecisionClosed",
        deletedId: DecisionId.make("card-1"),
        counts,
      })
    );

    expect(closed.cards).toEqual([]);
  })
);

it.effect("offers undo until the window ends or the answer is released", () =>
  Effect.gen(function* undoWindow() {
    const card = yield* answeredCard("card-1", 12_000);

    expect(undoLeftMs(card, 11_999)).toBe(1);
    expect(undoLeftMs(card, 12_000)).toBe(0);
    expect(undoLeftMs({ ...card, releasedAt: 3000 }, 3000)).toBe(0);
    expect(undoLeftMs({ ...card, state: "closed" }, 3000)).toBe(0);
    expect(undoLeftMs(yield* makeCard("card-2"), 0)).toBe(0);

    const inbox = applyFrame(emptyInbox, snapshot(1, [card]));
    expect(cardsInBucket(inbox, "urgent", 11_999)).toHaveLength(1);
    expect(cardsInBucket(inbox, "urgent", 12_000)).toHaveLength(0);
  })
);

const rowKeys = ["first", "second", "third"] as const;

const [approve, decline] = [
  { value: "approve", label: "Approve" },
  { value: "decline", label: "Decline" },
] as const;

const Pick = Schema.Literals(["approve", "decline", "missing", "stale"]);

const codeOf = (pick: typeof Pick.Type) => (pick === "missing" ? [] : [pick]);

const isOffered = (pick: typeof Pick.Type) =>
  pick === "approve" || pick === "decline";

it.effect.prop(
  "builds an answer only from a full, offered and read set of picks",
  {
    choice: Pick,
    picks: Schema.Struct({ first: Pick, second: Pick, third: Pick }),
    readTicked: Schema.Boolean,
    hashed: Schema.Boolean,
    guarded: Schema.Boolean,
  },
  ({ choice, guarded, hashed, picks, readTicked }) =>
    Effect.gen(function* completeness() {
      const options = [approve, decline] as const;

      const row = (key: (typeof rowKeys)[number]) => ({
        key,
        label: key,
        options,
        suggest: "approve",
      });

      const card = yield* makeCard("card-1", {
        suggest: "approve",
        rows: [row("first"), row("second"), row("third")],
        ...(guarded && { guard: { class: "send", specifics: "Exact words." } }),
      });

      const draft: DraftValue = {
        ...draftFor({}, card),
        attempt: 3,
        choice: codeOf(choice)[0] ?? null,
        rows: Object.fromEntries(
          rowKeys.flatMap((key) =>
            codeOf(picks[key]).map((code) => [key, code] as const)
          )
        ),
        readTicked,
        guardSeen: hashed ? (card.specificsHash ?? null) : null,
      };

      const complete =
        isOffered(choice) &&
        rowKeys.every((key) => isOffered(picks[key])) &&
        (!guarded || (readTicked && hashed));

      const answer = answerFrom(card, draft, "session");
      expect(Option.isSome(answer)).toBe(complete);

      if (Option.isSome(answer)) {
        expect(answer.value.guardSeen).toBe(card.specificsHash);
        expect(answer.value.contentDigest).toBe(card.contentDigest);
        expect(answer.value.submissionKey).toBe("web-desk.session.3");
      }
    })
);

it.effect(
  "a chat edit from 2 to 4000 readers discards picks but not the typed note",
  () =>
    Effect.gen(function* staleChoice() {
      const card = yield* makeCard("card-1", {
        need: "decision",
        why: "2 readers",
      });

      const draft = {
        ...draftFor({}, card),
        choice: "approve",
        note: "Double check.",
      };

      const model = {
        ...initialDesk,
        inbox: applyFrame(emptyInbox, snapshot(1, [card])),
        drafts: { [card.id]: draft },
      };

      const edited = {
        ...card,
        why: "4000 readers",
        cardRevision: card.cardRevision + 1,
      };

      const next = receiveFrame(model, snapshot(2, [edited]), 2000);
      expect(next.notices[card.id]).toBe(changedCopy);
      expect(draftFor(next.drafts, edited)).toMatchObject({
        choice: null,
        note: draft.note,
      });
      expect(
        Option.getOrThrow(answerFrom(edited, draft, "session")).cardRevision
      ).toBe(card.cardRevision);
    })
);

it.effect("notes, progress and snoozes leave unsubmitted picks alone", () =>
  Effect.gen(function* noEdit() {
    const card = yield* makeCard("card-1");

    const draft = {
      ...draftFor({}, card),
      choice: "approve",
      note: "Keep this.",
    };

    const model = {
      ...initialDesk,
      inbox: applyFrame(emptyInbox, snapshot(1, [card])),
      drafts: { [card.id]: draft },
    };

    for (const changes of [
      {
        personNotes: [
          {
            noteId: "a".repeat(64),
            receiptId: "note",
            at: 2000,
            body: "More info",
            cardRevision: 0,
          },
        ],
      },
      { progress: { sequence: 1, stage: "in_progress" } },
      { state: "snoozed", snoozedUntil: 9000, snoozeReason: "later" },
    ] as const) {
      const updated = { ...card, ...changes, updatedAt: 2000 };
      const next = receiveFrame(model, snapshot(2, [updated]), 2000);
      expect(next.notices[card.id]).toBeUndefined();
      expect(draftFor(next.drafts, updated)).toEqual(draft);
    }
  })
);

it.effect("drops picks but keeps the note when the question changes", () =>
  Effect.gen(function* changedQuestion() {
    const card = yield* makeCard("card-1");

    const draft: DraftValue = {
      ...draftFor({}, card),
      choice: "approve",
      note: "Ask again after lunch.",
      readTicked: true,
    };

    const rewritten = yield* makeCard("card-1", { title: "Another question" });
    const next = draftFor({ "card-1": draft }, rewritten);

    expect(next.choice).toBeNull();
    expect(next.readTicked).toBe(false);
    expect(next.note).toBe("Ask again after lunch.");
    expect(draftFor({ "card-1": draft }, card)).toEqual(draft);
  })
);

const at = (iso: string) => DateTime.toEpochMillis(DateTime.makeUnsafe(iso));

it("snoozes to local mornings across a clock change", () => {
  const zone = "America/Los_Angeles";
  const saturday = DateTime.makeUnsafe("2026-10-31T18:00:00Z");

  expect(snoozeUntil("fourHours", saturday, zone)).toBe(
    at("2026-10-31T22:00:00Z")
  );

  expect(snoozeUntil("tomorrow", saturday, zone)).toBe(
    at("2026-11-01T17:00:00Z")
  );

  expect(snoozeUntil("nextWeek", saturday, zone)).toBe(
    at("2026-11-02T17:00:00Z")
  );

  expect(
    snoozeUntil("nextWeek", DateTime.makeUnsafe("2026-11-02T18:00:00Z"), zone)
  ).toBe(at("2026-11-09T17:00:00Z"));
});
