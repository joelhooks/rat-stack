import { expect, it } from "@effect/vitest";
import { Arbitrary, Effect, Schema } from "effect";

import { AnnotateDecision } from "../src/annotate-decision.command.ts";
import { emptyCard, foldCard } from "../src/card-state.ts";
import type { Card } from "../src/card-state.ts";
import { CloseDecision } from "../src/close-decision.command.ts";
import type { CardCommand } from "../src/conformance.ts";
import { DecisionActor } from "../src/decision-actor.context.ts";
import { DecisionAnswered } from "../src/decision-answered.event.ts";
import { DecisionCard } from "../src/decision-card.aggregate.ts";
import { DecisionUndone } from "../src/decision-undone.event.ts";
import {
  choicesHash,
  contentDigest,
  sha256Hex,
  specificsHash,
} from "../src/digest.ts";
import { EditDecision } from "../src/edit-decision.command.ts";
import { NoteDecision } from "../src/note-decision.command.ts";
import { ProposeDecision } from "../src/propose-decision.command.ts";
import { RetierDecision } from "../src/retier-decision.command.ts";
import { SleepForInvestigation } from "../src/sleep-for-investigation.command.ts";
import { SnoozeDecision } from "../src/snooze-decision.command.ts";
import { TriageDecision } from "../src/triage-decision.command.ts";
import { UndoDecision } from "../src/undo-decision.command.ts";
import { Bucket, DecisionId, PersonTap } from "../src/values.ts";
import { WakeDecision } from "../src/wake-decision.command.ts";
import { foldWakes } from "../src/wake-schedule.ts";
import type { Wake } from "../src/wake-schedule.ts";
import { draft, open, submit } from "./fixture.ts";
import { desk, person, startRuntime, switchboard } from "./runtime.ts";

const Move = Schema.Struct({
  act: Schema.Literals([
    "propose",
    "open",
    "retitle",
    "refact",
    "note",
    "personNote",
    "move",
    "pin",
    "snooze",
    "investigate",
    "wake",
    "answer",
    "undo",
    "close",
  ]),
  card: Schema.Literals(["card-1", "card-2"]),
  bucket: Bucket,
  wait: Schema.Literals([0, 1, 4000, 9999, 10_000, 25_000]),
});

type MoveOf = typeof Move.Type;

const Pair = Schema.Struct({
  pair: Schema.Literals(["regret", "consult", "discuss", "respond", "held"]),
  card: Move.fields.card,
  before: Move.fields.wait,
  between: Schema.Literals([0, 4000, 9999, 10_000]),
});

const Scene = Schema.Union([Pair, Move]);

const History = Schema.Array(Scene).check(Schema.isBetweenLength(10, 16));

const pairs = {
  held: ["personNote", "move"],
  discuss: ["personNote", "note"],
  respond: ["personNote", "retitle"],
  consult: ["investigate", "wake"],
  regret: ["answer", "undo"],
} as const satisfies Record<
  (typeof Pair.Type)["pair"],
  readonly [MoveOf["act"], MoveOf["act"]]
>;

const movesOf = (scene: typeof Scene.Type): readonly MoveOf[] => {
  if ("act" in scene) {
    return [scene];
  }

  const { before, between, card, pair } = scene;
  const [first, second] = pairs[pair];

  return [
    { act: first, bucket: "urgent", card, wait: before },
    { act: second, bucket: "urgent", card, wait: between },
  ];
};

const opening: readonly MoveOf[] = [
  { act: "open", bucket: "urgent", card: "card-1", wait: 0 },
  { act: "open", bucket: "waiting", card: "card-2", wait: 0 },
];

const { ownerDesk: _ownerDesk, sideChatRef: _sideChatRef, ...proposal } = draft;

const eventJson = Schema.fromJsonString(
  Schema.Union(DecisionCard.definition.events)
);

const encodeEvent = Schema.encodeEffect(eventJson);

const decodeEvent = Schema.decodeUnknownEffect(eventJson);

const isAnswered = Schema.is(DecisionAnswered);

const isUndone = Schema.is(DecisionUndone);

interface Request {
  readonly actor: typeof DecisionActor.Type;
  readonly send: typeof CardCommand.Type;
}

const sideChatRef = { environmentId: "env-1", threadId: "side-1" };

const requestOf = Effect.fnUntraced(function* requestOf(
  { act, bucket, card }: typeof Move.Type,
  record: Card | null,
  index: number,
  now: number
) {
  const answer = yield* submit({
    cardRevision: record?.cardRevision ?? 0,
    contentDigest: record?.contentDigest ?? "0".repeat(64),
    rows: record?.rows === undefined ? undefined : { intro: "cut" },
    submissionKey: `key-${index}`,
  });

  const requests: Record<typeof act, Request> = {
    propose: {
      actor: desk("press"),
      send: new ProposeDecision({ card: { ...proposal, bucket } }),
    },
    open: { actor: switchboard, send: open({ bucket }) },
    retitle: {
      actor: switchboard,
      send: new TriageDecision({ patch: { title: `Title ${index}` } }),
    },
    refact: {
      actor: switchboard,
      send: new TriageDecision({
        patch: { facts: [{ k: "Step", v: String(index) }] },
      }),
    },
    personNote: {
      actor: person,
      send: new NoteDecision({
        body: `Ask ${index}`,
        cardRevision: 0,
        idempotencyKey: `note-${index}`,
        provenance: answer.provenance,
      }),
    },
    note: {
      actor: switchboard,
      send: new AnnotateDecision({ body: `Note ${index}` }),
    },
    move: {
      actor: switchboard,
      send: new TriageDecision({ patch: { bucket } }),
    },
    pin: { actor: person, send: new RetierDecision({ bucket }) },
    snooze: {
      actor: person,
      send: new SnoozeDecision({ snoozedUntil: now + 6000 }),
    },
    investigate: {
      actor: person,
      send: new SleepForInvestigation({ sideChatRef, wakeBy: now + 12_000 }),
    },
    wake: {
      actor: DecisionActor.cases.SideChatAgent.make({
        decisionId: DecisionId.make(card),
        threadId: "side-1",
      }),
      send: new WakeDecision({}),
    },
    answer: { actor: person, send: answer },
    undo: {
      actor: person,
      send: new UndoDecision({
        submissionKey: record?.receipts.at(-1)?.submissionKey ?? "none",
      }),
    },
    close: {
      actor: switchboard,
      send: new CloseDecision({ reason: "covered" }),
    },
  };

  return requests[act];
});

const expectNoteChange = (act: MoveOf["act"], before: Card, after: Card) => {
  if (
    act === "personNote" &&
    before.openedAt !== undefined &&
    before.state !== "closed"
  ) {
    expect(after.answer).toEqual(before.answer);
    expect(after.receipts).toEqual(before.receipts);
    expect(after.releasedAt).toBe(before.releasedAt);
    expect(after.personNotes).toHaveLength(
      (before.personNotes?.length ?? 0) + 1
    );
    expect(after.state).toBe(
      before.state === "answered" ? "answered" : "snoozed"
    );

    if (before.state !== "answered") {
      expect(after.withDesk?.until).toBe(after.updatedAt + 86_400_000);
    }
  }

  if (before.withDesk !== undefined) {
    if (["note", "move", "pin", "wake"].includes(act)) {
      expect(after.withDesk).toEqual(before.withDesk);
    }

    if (["refact", "retitle", "close"].includes(act)) {
      expect(after.withDesk).toBeUndefined();
      expect(after.personNotes?.at(-1)?.answeredAt).toBe(after.updatedAt);
    }
  }
};

const expectLawfulChange = (
  act: (typeof Move.Type)["act"],
  before: Card,
  after: Card
) => {
  expect(after.cardRevision).toBeGreaterThanOrEqual(before.cardRevision);
  expect(after.notes.slice(0, before.notes.length)).toEqual(before.notes);

  if (["refact", "note", "investigate", "wake"].includes(act)) {
    expect(after.contentDigest).toBe(before.contentDigest);
    expect(after.cardRevision).toBe(before.cardRevision);
  }

  expectNoteChange(act, before, after);

  if (act === "wake") {
    expect(after.bucket).toBe(before.bucket);
    expect(after.personBucketPin).toBe(before.personBucketPin);

    if (before.snoozeReason === "later" && before.withDesk === undefined) {
      expect(after.state).toBe("snoozed");
    }
  }

  if (
    act === "move" &&
    (before.personBucketPin || before.state === "snoozed")
  ) {
    expect(after.bucket).toBe(before.bucket);
  }
};

it.effect(
  "chat freshness follows what the person reads, including on replay, without invalidating taps",
  () =>
    Effect.gen(function* freshness() {
      const runtime = yield* startRuntime();
      const target = DecisionId.make("card-1");
      const reversible = { value: true, why: "Restorable" };
      yield* runtime.step({
        actor: switchboard,
        target,
        at: 1000,
        send: open({ need: "decision", reversible }),
      });

      const before = yield* Effect.fromNullishOr(
        (yield* runtime.cards.get(target)).record
      );

      const patches = [
        { why: "Send to two readers" },
        { facts: [{ k: "Readers", v: "2" }] },
        { facts: [{ k: "Readers", v: "3" }] },
        { statusSummary: "Reviewed" },
        { suggest: "decline" },
        {
          rows: [
            {
              key: "intro",
              label: "Intro",
              options: [
                { value: "keep", label: "Keep it" },
                { value: "cut", label: "Cut it" },
              ],
              suggest: "cut",
            },
          ],
        },
        { bucket: "waiting" },
      ] as const;

      let expected = 1000;
      let replay = emptyCard;
      let cursor = 0;

      for (const [index, patch] of patches.entries()) {
        const at = 2000 + index;

        const outcome = yield* runtime.step({
          actor: switchboard,
          target,
          at,
          send: new TriageDecision({ patch }),
        });

        expect(outcome).toBe("changed");

        if (!("bucket" in patch)) {
          expected = at;
        }

        const record = yield* Effect.fromNullishOr(
          (yield* runtime.cards.get(target)).record
        );

        expect(record.contentChangedAt).toBe(expected);
        expect(record.cardRevision).toBe(before.cardRevision);
        expect(record.contentDigest).toBe(before.contentDigest);
        expect(record.reversible).toEqual(reversible);

        for (const row of runtime.rows.slice(cursor)) {
          replay = foldCard(
            replay,
            yield* decodeEvent(yield* encodeEvent(row.event)),
            { id: target }
          );
        }

        cursor = runtime.rows.length;
        expect(replay.record).toEqual(record);
      }
    })
);

it.effect.prop(
  "any history keeps proposals hidden, counts honest and wakes exact",
  { scenes: Arbitrary.schema(History) },
  ({ scenes }) =>
    Effect.gen(function* history() {
      const runtime = yield* startRuntime();
      const inbox = yield* runtime.personApi(person);
      const moves = [...opening, ...scenes.flatMap(movesOf)];
      let now = 1000;

      for (const [index, move] of moves.entries()) {
        now += move.wait;
        yield* runtime.moveTo(now);
        const target = DecisionId.make(move.card);
        const { record: before } = yield* runtime.cards.get(target);
        const { actor, send } = yield* requestOf(move, before, index, now);
        yield* runtime.step({ actor, at: now, send, target });
        const { record: after } = yield* runtime.cards.get(target);

        if (before !== null && after !== null) {
          expectLawfulChange(move.act, before, after);
        }

        const tally = { someday: 0, urgent: 0, waiting: 0 };
        const openIds: string[] = [];

        for (const id of ["card-1", "card-2"]) {
          const { record } = yield* runtime.cards.get(DecisionId.make(id));

          if (record?.state === "open") {
            tally[record.bucket] += 1;
            openIds.push(id);
          }
        }

        expect(yield* inbox.GetCounts({})).toEqual(tally);

        const listed = yield* inbox.ListInbox({});
        expect(listed.entries.map(({ id }) => id).toSorted()).toEqual(openIds);
      }

      now += 10_000;
      yield* runtime.moveTo(now);

      const undone = new Set<string>();

      for (const id of ["card-1", "card-2"]) {
        const key = { id: DecisionId.make(id) };
        let replay = emptyCard;

        for (const row of runtime.rows.filter((entry) => entry.id === id)) {
          const stored = yield* decodeEvent(yield* encodeEvent(row.event));
          replay = foldCard(replay, stored, key);
        }

        expect(replay.record).toEqual(
          (yield* runtime.cards.get(key.id)).record
        );
      }

      const answered: DecisionAnswered[] = [];
      let scheduled: readonly (typeof Wake.Type)[] = [];

      for (const { event } of runtime.rows) {
        scheduled = foldWakes(scheduled, event);

        if (isUndone(event)) {
          undone.add(event.submissionKey);
        }

        if (isAnswered(event)) {
          answered.push(event);
        }
      }

      const due = answered
        .flatMap(({ executableAt, submissionKey }) =>
          executableAt <= now && !undone.has(submissionKey)
            ? [submissionKey]
            : []
        )
        .toSorted();

      const woken = runtime.wakes.map(({ submissionKey }) => submissionKey);

      const planned = scheduled.flatMap(({ executableAt, submissionKey }) =>
        executableAt <= now ? [submissionKey] : []
      );

      expect(woken.toSorted()).toEqual(due);
      expect(planned.toSorted()).toEqual(due);
      expect(runtime.failures).toEqual([]);
    }),
  { arbitrary: { runs: 30 } }
);

const ChatHistory = Schema.Array(
  Schema.Struct({
    action: Schema.Literals([
      "note",
      "answer",
      "undo",
      "edit",
      "close",
      "investigate",
      "invalid",
    ]),
    threadId: Schema.Literals(["side-1", "side-2"]),
    environmentId: Schema.Literals(["env-1", "env-2"]),
    repeat: Schema.Boolean,
  })
).check(Schema.isBetweenLength(6, 14));

it.effect.prop(
  "only investigation can replace a chat across person actions and refusals leave the whole history intact",
  { moves: Arbitrary.schema(ChatHistory) },
  ({ moves }) =>
    Effect.gen(function* chats() {
      const runtime = yield* startRuntime();

      const actor = {
        ...person,
        sideChatAnswers: true,
        sideChatEdits: true,
        sideChatClose: true,
        sideChatTie: true,
      };

      const target = DecisionId.make("card-1");
      yield* runtime.step({
        actor: switchboard,
        target,
        at: 1000,
        send: open({
          need: "decision",
          reversible: { value: true, why: "Restorable" },
          sideChatRef: undefined,
        }),
      });
      let expected: typeof sideChatRef | undefined;

      let saved: typeof CardCommand.Type | undefined;

      for (const [
        i,
        { action, threadId, environmentId, repeat },
      ] of moves.entries()) {
        const at = 2000 + i;
        const before = yield* runtime.cards.get(target);
        const card = yield* Effect.fromNullishOr(before.record);
        const { cardRevision, contentDigest: digest, contentChangedAt } = card;
        const tieSideChat = { environmentId, threadId };
        const messageId = `msg-${i}`;

        const provenance = PersonTap.make({
          surface: "side-chat",
          receiptId: messageId,
          saidInChat: { threadId, messageId, delegated: false },
        });

        const common = { cardRevision, provenance, tieSideChat };

        const note = {
          cardRevision,
          provenance,
          body: "Check this",
          idempotencyKey: messageId,
        };

        const answer = yield* submit({
          ...common,
          contentDigest: digest,
          submissionKey: messageId,
        });

        const commands = {
          answer,
          invalid: yield* submit({
            ...common,
            contentDigest: digest,
            submissionKey: messageId,
            values: { choice: "unknown" },
          }),
          edit: new EditDecision({
            ...common,
            contentChangedAt,
            contentDigest: digest,
            note: "Update summary",
            patch: { statusSummary: messageId },
          }),
          close: new NoteDecision({
            ...note,
            close: true,
            tieSideChat,
            contentChangedAt,
          }),
          note: new NoteDecision(note),
          undo: new UndoDecision({
            submissionKey: card.answer?.submissionKey ?? "absent",
          }),
          investigate: new SleepForInvestigation({
            sideChatRef: tieSideChat,
            wakeBy: at + 100_000,
          }),
        };

        const count = runtime.rows.length;

        const outcome = yield* runtime.step({
          actor,
          target,
          at,
          send: commands[action],
        });

        const after = yield* runtime.cards.get(target);

        const tying = ["edit", "close", "answer", "invalid"].includes(action);

        if (
          tying &&
          expected !== undefined &&
          (expected.threadId !== threadId ||
            expected.environmentId !== environmentId)
        ) {
          expect(outcome).toBe("SideChatTaken");
        }

        if (
          tying &&
          expected === undefined &&
          card.state !== "closed" &&
          card.state !== "answered" &&
          action !== "invalid"
        ) {
          expect(outcome).toBe("changed");
        }

        if (outcome !== "changed") {
          expect(after).toEqual(before);
          expect(runtime.rows).toHaveLength(count);
        } else if (action === "investigate") {
          expected = tieSideChat;
        } else if (tying) {
          expect(action).not.toBe("invalid");
          expected ??= tieSideChat;
          saved = commands[action];
        }

        expect(after.record?.sideChatRef).toEqual(expected);

        if (repeat && saved !== undefined) {
          const rows = runtime.rows.length;
          expect(
            yield* runtime.step({
              actor: { ...actor, sideChatTie: false },
              target,
              at,
              send: saved,
            })
          ).toBe("unchanged");
          expect(runtime.rows).toHaveLength(rows);
          expect(yield* runtime.cards.get(target)).toEqual(after);
        }
      }
    })
);

const Words = Schema.String.check(Schema.isBetweenLength(1, 40));

it.effect.prop(
  "each hash moves with what the person agrees to and nothing else",
  { change: Arbitrary.schema(Words), other: Arbitrary.schema(Words) },
  ({ change, other }) =>
    Effect.gen(function* scope() {
      const guard = { class: "money", specifics: change };
      const before = yield* contentDigest({ ...draft, guard });

      const unseen = {
        ...draft,
        guard: { ...guard, class: other },
        statusSummary: other,
        suggest: other,
        why: other,
      };

      expect(yield* contentDigest(unseen)).toBe(before);

      const [first, ...rest] = draft.choices;
      // oxlint-disable-next-line unicorn/no-thenable -- the card contract names this field then, and its value is a string
      const promised = { ...first, then: change };
      const relabelled = { ...first, label: `${first.label}${change}` };

      const digests = yield* Effect.all([
        contentDigest({ ...draft, guard, title: `${draft.title}${change}` }),
        contentDigest({ ...draft, guard, rows: undefined }),
        contentDigest({
          ...draft,
          guard: { ...guard, specifics: `${change}.` },
        }),
        contentDigest({ ...draft, guard, choices: [promised, ...rest] }),
        contentDigest({ ...draft, guard, choices: [relabelled, ...rest] }),
      ]);

      expect(new Set([before, ...digests]).size).toBe(digests.length + 1);

      expect(yield* specificsHash(guard)).toBe(yield* sha256Hex(change));
      expect(yield* choicesHash(draft.choices, draft.rows)).not.toBe(
        yield* choicesHash(draft.choices)
      );
    })
);
