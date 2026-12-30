import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { emptyCard, foldCard } from "../src/card-state.ts";
import { DecisionCard } from "../src/decision-card.aggregate.ts";
import { PersonTap } from "../src/values.ts";
import { cardId, draft, open, submit } from "./fixture.ts";
import { person, startRuntime, switchboard } from "./runtime.ts";

const actor = { ...person, sideChatEdits: true, sideChatAnswers: true };

const message = (messageId: string) =>
  PersonTap.make({
    surface: "side-chat",
    receiptId: messageId,
    saidInChat: { threadId: "side-1", messageId, delegated: false },
  });

const target = cardId;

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
        idempotencyKey: "close",
        provenance: message("new"),
      };

      const edit = {
        contentDigest: record.contentDigest,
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

      const changed = yield* inbox.EditDecision(target, edit);
      expect(changed.reply.record?.reversible).toBeUndefined();
      expect(changed.reply.record?.title).toBe("New question");

      const closed = yield* inbox.NoteDecision(target, {
        ...close,
        cardRevision: record.cardRevision + 1,
        provenance: message("withdraw"),
      });

      const saved = yield* inbox.EditDecision(target, edit);
      expect(saved.reply.record).toEqual(closed.reply.record);
      expect(saved.reply.record?.personEdits).toHaveLength(1);
    })
);
