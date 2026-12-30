import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { emptyCard, foldCard } from "../src/card-state.ts";
import { DecisionCard } from "../src/decision-card.aggregate.ts";
import { PersonTap } from "../src/values.ts";
import { cardId, draft, open, submit } from "./fixture.ts";
import { person, startRuntime, switchboard } from "./runtime.ts";

const actor = {
  ...person,
  sideChatEdits: true,
  sideChatClose: true,
  sideChatAnswers: true,
};

const message = (messageId: string) =>
  PersonTap.make({
    surface: "side-chat",
    receiptId: messageId,
    saidInChat: { threadId: "side-1", messageId, delegated: false },
  });

const target = cardId;

it.effect(
  "an edit prepared before Switchboard corrected why must be reviewed again",
  () =>
    Effect.gen(function* stale() {
      const runtime = yield* startRuntime();
      const editor = yield* runtime.switchboardApi(switchboard);
      const inbox = yield* runtime.personApi(actor);
      yield* runtime.step({
        actor: switchboard,
        target,
        at: 1000,
        send: open({ need: "decision", why: "2 readers" }),
      });

      const before = yield* Effect.fromNullishOr(
        (yield* runtime.cards.get(target)).record
      );

      const input = {
        cardRevision: before.cardRevision,
        contentDigest: before.contentDigest,
        contentChangedAt: before.contentChangedAt,
        provenance: message("change"),
        note: "Change summary",
        patch: { statusSummary: "Confirmed" },
      };

      yield* runtime.moveTo(2000);

      const corrected = {
        patch: { why: "4000 readers" },
        idempotencyKey: "correct",
        personEditsSeen: 0,
      };

      const correction = yield* editor.TriageDecision(target, corrected);

      const current = yield* Effect.fromNullishOr(correction.reply.record);
      expect(current.cardRevision).toBe(before.cardRevision);
      expect(current.contentDigest).toBe(before.contentDigest);

      for (const contentChangedAt of [input.contentChangedAt, undefined]) {
        expect(
          yield* Effect.flip(
            inbox.EditDecision(target, { ...input, contentChangedAt })
          )
        ).toHaveProperty("_tag", "SubmissionConflict");
      }

      const fresh = { ...input, contentChangedAt: current.contentChangedAt };
      yield* runtime.moveTo(3000);
      const saved = yield* inbox.EditDecision(target, fresh);
      expect(saved.reply.record?.statusSummary).toBe("Confirmed");
      expect(yield* inbox.EditDecision(target, fresh)).toEqual(saved);
      const retry = yield* editor.TriageDecision(target, corrected);
      expect(retry.version).toBe(saved.version);
      expect(retry.reply.record).toEqual(saved.reply.record);

      const conflict = yield* Effect.flip(
        editor.TriageDecision(target, {
          ...corrected,
          idempotencyKey: "stale",
        })
      );

      expect(conflict).toHaveProperty("_tag", "SubmissionConflict");
      expect(conflict).toHaveProperty("record", saved.reply.record);
    })
);

it.effect(
  "a correction to why blocks stale withdrawals but not ordinary notes",
  () =>
    Effect.gen(function* correctedClose() {
      const runtime = yield* startRuntime();
      const editor = yield* runtime.switchboardApi(switchboard);

      const inbox = yield* runtime.personApi({
        ...person,
        sideChatClose: true,
      });

      yield* runtime.step({
        actor: switchboard,
        target,
        at: 1000,
        send: open({ need: "decision", why: "2 readers" }),
      });

      const before = yield* Effect.fromNullishOr(
        (yield* runtime.cards.get(target)).record
      );

      yield* runtime.moveTo(2000);

      const correction = yield* editor.TriageDecision(target, {
        patch: { why: "4000 readers" },
        personEditsSeen: 0,
      });

      const current = yield* Effect.fromNullishOr(correction.reply.record);
      expect(current.cardRevision).toBe(before.cardRevision);
      expect(current.contentChangedAt).toBe(2000);

      const close = {
        close: true,
        body: "Withdraw",
        idempotencyKey: "close",
        cardRevision: before.cardRevision,
        provenance: message("withdraw"),
      };

      for (const contentChangedAt of [before.contentChangedAt, undefined]) {
        const refusal = yield* Effect.flip(
          inbox.NoteDecision(target, { ...close, contentChangedAt })
        );

        expect(refusal).toHaveProperty("_tag", "SubmissionConflict");
        expect(refusal).toHaveProperty("record", current);
      }

      expect((yield* runtime.cards.get(target)).record).toEqual(current);

      const noted = yield* inbox.NoteDecision(target, {
        body: "Check the list",
        idempotencyKey: "note",
        cardRevision: before.cardRevision,
        provenance: PersonTap.make({ surface: "phone", receiptId: "tap" }),
      });

      expect(noted.reply.record?.personNotes?.[0]?.body).toBe("Check the list");
      const fresh = { ...close, contentChangedAt: current.contentChangedAt };
      const closed = yield* inbox.NoteDecision(target, fresh);
      expect(closed.reply.record?.closing?.withdrawn).toBe(true);
      expect(yield* inbox.NoteDecision(target, fresh)).toEqual(closed);
    })
);

it.effect(
  "a person can withdraw an unguarded approval but cannot reword it",
  () =>
    Effect.gen(function* approval() {
      const runtime = yield* startRuntime();
      const inbox = yield* runtime.personApi(actor);
      yield* runtime.step({
        actor: switchboard,
        target,
        at: 1000,
        send: open({ need: "approval", guard: undefined }),
      });

      const card = yield* Effect.fromNullishOr(
        (yield* runtime.cards.get(target)).record
      );

      const provenance = message("approval");

      const input = {
        cardRevision: card.cardRevision,
        contentDigest: card.contentDigest,
        contentChangedAt: card.contentChangedAt,
        provenance,
        note: "Withdraw",
        patch: { title: "New title" },
      };

      expect(
        yield* Effect.flip(inbox.EditDecision(target, input))
      ).toHaveProperty("_tag", "Incomplete");

      const closed = yield* inbox.NoteDecision(target, {
        body: "Withdraw",
        cardRevision: card.cardRevision,
        contentChangedAt: card.contentChangedAt,
        provenance,
        idempotencyKey: "close",
        close: true,
      });

      expect(closed.reply.record?.closing?.withdrawn).toBe(true);
      expect(closed.reply.record?.title).toBe(card.title);
    })
);

const reversible = { value: true, why: "Restorable" };

const eventJson = Schema.fromJsonString(
  Schema.Union(DecisionCard.definition.events)
);

const encode = Schema.encodeEffect(eventJson);

const decode = Schema.decodeUnknownEffect(eventJson);

it.effect(
  "an edit waits for a real reply, invalidates stale answers and reaches the owner with the answer",
  () =>
    Effect.gen(function* edit() {
      const runtime = yield* startRuntime();
      const inbox = yield* runtime.personApi(actor);
      yield* runtime.step({
        actor: switchboard,
        at: 1000,
        target,
        send: open({
          need: "decision",
          reversible,
          choices: [
            ...draft.choices,
            { value: "third", label: "Third" },
            { value: "later", label: "Later" },
          ],
          suggest: "third",
        }),
      });

      const waiting = yield* inbox.NoteDecision(target, {
        body: "Check first",
        idempotencyKey: "note",
        cardRevision: 0,
        provenance: PersonTap.make({ surface: "phone", receiptId: "tap" }),
      });

      const before = yield* Effect.fromNullishOr(waiting.reply.record);

      const input = {
        cardRevision: 0,
        contentDigest: before.contentDigest,
        contentChangedAt: before.contentChangedAt,
        provenance: message("first"),
        note: "Drop the third option",
        patch: { dropChoice: "third" },
      };

      yield* runtime.moveTo(2000);
      const dropped = yield* inbox.EditDecision(target, input);
      expect(yield* inbox.EditDecision(target, input)).toEqual(dropped);
      expect(
        yield* Effect.flip(
          inbox.EditDecision(target, {
            ...input,
            patch: { title: "Different" },
          })
        )
      ).toHaveProperty("_tag", "SubmissionConflict");
      const card = yield* Effect.fromNullishOr(dropped.reply.record);
      expect(card.reversible).toEqual(reversible);
      expect(card.suggest).toBeUndefined();
      expect(card.contentChangedAt).toBe(2000);
      expect(card.personEdits?.[0]?.before.suggest).toBe("third");
      expect(card.personEdits?.[0]?.after.choices).toEqual(card.choices);
      expect(card.withDesk).toEqual(before.withDesk);
      expect(card.personNotes?.[0]?.answeredAt).toBeUndefined();

      const next = {
        ...input,
        cardRevision: card.cardRevision,
        contentDigest: card.contentDigest,
        contentChangedAt: card.contentChangedAt,
        provenance: message("second"),
      };

      for (const dropChoice of ["later", "approve", "missing"]) {
        expect(
          yield* Effect.flip(
            inbox.EditDecision(target, { ...next, patch: { dropChoice } })
          )
        ).toHaveProperty("_tag", "Incomplete");
      }

      yield* runtime.moveTo(3000);

      const edited = yield* inbox.EditDecision(target, {
        ...next,
        note: "Update the reason",
        patch: { why: "New reason" },
      });

      const after = yield* Effect.fromNullishOr(edited.reply.record);
      expect(after.contentDigest).toBe(card.contentDigest);
      expect(after.cardRevision).toBe(card.cardRevision + 1);
      expect(after.withDesk).toEqual(before.withDesk);
      const step = { actor, target, at: 4000 };

      const send = yield* submit({
        contentDigest: card.contentDigest,
        cardRevision: card.cardRevision,
      });

      expect(yield* runtime.step({ ...step, send })).toBe("SubmissionConflict");

      const current = {
        contentDigest: after.contentDigest,
        cardRevision: after.cardRevision,
      };

      expect(
        yield* runtime.step({
          ...step,
          send: yield* submit({ ...current, provenance: message("first") }),
        })
      ).toBe("SubmissionConflict");
      expect(
        yield* runtime.step({
          ...step,
          send: yield* submit({ ...current, provenance: message("third") }),
        })
      ).toBe("changed");
      const final = (yield* runtime.cards.get(target)).record;
      expect(final?.answer?.personEdits).toEqual(after.personEdits);
      expect(final?.answer?.personEdits?.[1]?.note).toBe("Update the reason");
      let replay = emptyCard;

      for (const row of runtime.rows) {
        replay = foldCard(replay, yield* decode(yield* encode(row.event)), {
          id: target,
        });
      }

      expect(replay.record).toEqual(final);
      const saved = yield* inbox.EditDecision(target, input);
      expect(saved.reply.record).toEqual(final);
      expect(saved.reply.record?.personEdits).toHaveLength(2);

      const close = {
        close: true,
        body: "Withdraw",
        idempotencyKey: "close",
        cardRevision: after.cardRevision,
        provenance: message("fourth"),
      };

      expect(
        yield* Effect.flip(inbox.NoteDecision(target, close))
      ).toHaveProperty("_tag", "AlreadyClosed");
    })
);

it.effect(
  "only enabled bound messages may edit or withdraw; undo does not free a message",
  () =>
    Effect.gen(function* limits() {
      const runtime = yield* startRuntime();
      yield* runtime.step({
        actor: switchboard,
        target,
        at: 1000,
        send: open({ need: "decision", reversible }),
      });
      const send = yield* submit({ provenance: message("used") });
      expect(yield* runtime.step({ actor, at: 2000, target, send })).toBe(
        "changed"
      );
      const inbox = yield* runtime.personApi(actor);
      const off = yield* runtime.personApi(person);

      const undo = yield* inbox.UndoDecision(target, {
        submissionKey: send.submissionKey,
      });

      const record = yield* Effect.fromNullishOr(undo.reply.record);

      const close = {
        close: true,
        body: "Withdraw",
        cardRevision: record.cardRevision,
        contentChangedAt: record.contentChangedAt,
        idempotencyKey: "close",
        provenance: message("new"),
      };

      const edit = {
        contentDigest: record.contentDigest,
        contentChangedAt: record.contentChangedAt,
        cardRevision: record.cardRevision,
        provenance: message("new"),
        note: "Retitle",
        patch: { title: "New question" },
      };

      expect(yield* Effect.flip(off.EditDecision(target, edit))).toHaveProperty(
        "_tag",
        "Incomplete"
      );
      expect(
        yield* Effect.flip(off.NoteDecision(target, close))
      ).toHaveProperty("_tag", "Incomplete");

      for (const provenance of [
        PersonTap.make({ surface: "phone", receiptId: "tap" }),
        message("used"),
        PersonTap.make({
          ...message("other"),
          saidInChat: {
            threadId: "wrong",
            messageId: "other",
            delegated: false,
          },
        }),
      ]) {
        const reason =
          provenance.receiptId === "used" ? "SubmissionConflict" : "Incomplete";

        expect(
          yield* Effect.flip(
            inbox.EditDecision(target, { ...edit, provenance })
          )
        ).toHaveProperty("_tag", reason);
        expect(
          yield* Effect.flip(
            inbox.NoteDecision(target, { ...close, provenance })
          )
        ).toHaveProperty("_tag", reason);
      }

      const editsOnly = yield* runtime.personApi({
        ...person,
        sideChatEdits: true,
      });

      const closeOnly = yield* runtime.personApi({
        ...person,
        sideChatClose: true,
      });

      const closeRefusal = yield* Effect.flip(
        editsOnly.NoteDecision(target, close)
      );

      expect(closeRefusal).toHaveProperty("_tag", "Incomplete");
      expect(closeRefusal).toHaveProperty("missing", [
        "Closing cards in chat is off. Leave a note for the desk.",
      ]);

      const editRefusal = yield* Effect.flip(
        closeOnly.EditDecision(target, edit)
      );

      expect(editRefusal).toHaveProperty("_tag", "Incomplete");
      expect(editRefusal).toHaveProperty("missing", [
        "Chat edits are off. Leave a note for the desk.",
      ]);
      const changed = yield* editsOnly.EditDecision(target, edit);
      expect(changed.reply.record?.reversible).toBeUndefined();
      expect(changed.reply.record?.title).toBe("New question");

      const closed = yield* closeOnly.NoteDecision(target, {
        ...close,
        contentChangedAt: changed.reply.record?.contentChangedAt,
        cardRevision: record.cardRevision + 1,
        provenance: message("withdraw"),
      });

      const saved = yield* inbox.EditDecision(target, edit);
      expect(saved.reply.record).toEqual(closed.reply.record);
      expect(saved.reply.record?.personEdits).toHaveLength(1);
    })
);
