import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { DecisionActor } from "../src/decision-actor.context.ts";
import { NoteDecision } from "../src/note-decision.command.ts";
import { PersonTap } from "../src/values.ts";
import { cardId, draft, open, submit } from "./fixture.ts";
import { desk, person, startRuntime, switchboard } from "./runtime.ts";

const note = {
  body: "  Who else is on this list?\n",
  cardRevision: 0,
  idempotencyKey: "first",
  provenance: PersonTap.make({ receiptId: "tap-1", surface: "phone" }),
};

const day = 86_400_000;

for (const response of ["wake", "triage"] as const) {
  it.effect(
    `a ${response} answers the note but respects a longer personal Later`,
    () =>
      Effect.gen(function* later() {
        const runtime = yield* startRuntime();
        const inbox = yield* runtime.personApi(person);
        const editor = yield* runtime.switchboardApi(switchboard);
        yield* runtime.step({
          actor: switchboard,
          at: 1000,
          send: open(),
          target: cardId,
        });
        yield* inbox.SnoozeDecision(cardId, { snoozedUntil: 7 * day });
        const waiting = yield* inbox.NoteDecision(cardId, note);
        expect(waiting.reply.record?.withDesk?.until).toBe(day + 1000);
        expect(waiting.reply.record?.snoozedUntil).toBe(7 * day);
        yield* runtime.moveTo(2000);

        const { reply } = yield* response === "wake"
          ? editor.WakeDecision(cardId, {})
          : editor.TriageDecision(cardId, { patch: { title: "Revised" } });

        expect(reply.record?.personNotes?.[0]?.answeredAt).toBe(2000);
        expect(reply.record?.withDesk).toBeUndefined();
        expect(reply.record?.snoozedUntil).toBe(7 * day);
        yield* runtime.moveTo(2 * day);
        expect((yield* runtime.cards.get(cardId)).record?.state).toBe(
          "snoozed"
        );
        yield* runtime.moveTo(7 * day);
        expect((yield* runtime.cards.get(cardId)).record?.state).toBe("open");
      })
  );
}

for (const method of ["AnnotateDecision", "WakeDecision"] as const) {
  it.effect(
    `a late side chat's ${method} saves its words once but only Switchboard can end the desk wait`,
    () =>
      Effect.gen(function* lateChat() {
        const runtime = yield* startRuntime();
        const inbox = yield* runtime.personApi(person);
        const editor = yield* runtime.switchboardApi(switchboard);
        const sideChatRef = { environmentId: "env", threadId: "late" };

        const chat = yield* runtime.sideChatApi(
          DecisionActor.cases.SideChatAgent.make({
            decisionId: cardId,
            threadId: sideChatRef.threadId,
          })
        );

        yield* runtime.step({
          actor: switchboard,
          at: 1000,
          send: open(),
          target: cardId,
        });
        yield* inbox.SleepForInvestigation(cardId, { sideChatRef });
        yield* inbox.NoteDecision(cardId, {
          ...note,
          idempotencyKey: "earlier",
          body: "Check the list.",
        });
        const waiting = yield* inbox.NoteDecision(cardId, note);
        const idempotencyKey = "finished";
        const summary = "Here is what I found.";

        const finish =
          method === "WakeDecision"
            ? chat.WakeDecision(cardId, { summary, idempotencyKey })
            : chat.AnnotateDecision(cardId, {
                body: summary,
                idempotencyKey,
                wake: true,
              });

        yield* runtime.moveTo(2000);
        yield* finish;
        yield* finish;
        yield* chat.WakeDecision(cardId, {});
        const still = yield* inbox.GetDecision({ decisionId: cardId });
        expect(still.state).toBe("snoozed");
        expect(still.withDesk).toEqual(waiting.reply.record?.withDesk);
        expect(still.snoozedUntil).toBe(day + 1000);
        expect(still.personNotes?.[0]?.answeredAt).toBeUndefined();
        expect(still.notes.map(({ body }) => body)).toEqual([summary]);
        yield* runtime.moveTo(3000);
        const { reply } = yield* editor.WakeDecision(cardId, {});
        expect(reply.record?.state).toBe("open");
        expect(reply.record?.withDesk).toBeUndefined();
        expect(
          reply.record?.personNotes?.map(({ answeredAt }) => answeredAt)
        ).toEqual([3000, 3000]);
      })
  );
}

it.effect(
  "a second note resets the deadline but neither note releases guarded work",
  () =>
    Effect.gen(function* guarded() {
      const runtime = yield* startRuntime();
      const editor = yield* runtime.switchboardApi(switchboard);
      const inbox = yield* runtime.personApi(person);

      const {
        ownerDesk: _ownerDesk,
        sideChatRef: _sideChatRef,
        ...proposal
      } = draft;

      const press = yield* runtime.deskApi(desk("press"));
      yield* press.ProposeDecision(cardId, { card: proposal });
      expect(
        (yield* inbox.NoteDecision(cardId, note).pipe(Effect.flip))._tag
      ).toBe("NotFound");
      yield* editor.OpenDecision(cardId, {
        card: {
          ...draft,
          guard: { class: "send", specifics: "Send the digest" },
        },
      });
      yield* editor.TriageDecision(cardId, {
        patch: { title: "Send to the new list" },
      });
      yield* runtime.moveTo(1000);
      const first = yield* inbox.NoteDecision(cardId, note);
      expect(first.reply.record?.personNotes?.[0]).toMatchObject({
        body: note.body,
        cardRevision: 0,
        receiptId: "tap-1",
      });
      expect(first.reply.record?.cardRevision).toBeGreaterThan(0);

      const conflict = yield* inbox
        .NoteDecision(cardId, { ...note, body: note.body.trim() })
        .pipe(Effect.flip);

      expect(conflict._tag).toBe("SubmissionConflict");
      yield* runtime.step({
        actor: person,
        at: 2000,
        target: cardId,
        send: new NoteDecision({ ...note, idempotencyKey: "second" }),
      });
      yield* runtime.moveTo(day + 1000);
      expect((yield* runtime.cards.get(cardId)).record?.snoozedUntil).toBe(
        day + 2000
      );
      yield* runtime.moveTo(day + 2000);
      const { record } = yield* runtime.cards.get(cardId);
      expect(record?.state).toBe("open");
      expect(record?.withDesk).toBeUndefined();
      expect(record?.personNotes?.map(({ answeredAt }) => answeredAt)).toEqual([
        undefined,
        undefined,
      ]);
      expect(record?.answer).toBeUndefined();
      expect(record?.receipts).toEqual([]);
      expect(runtime.rows.map(({ event }) => event._tag)).not.toContain(
        "AnswerReleased"
      );
      expect(runtime.wakes).toEqual([]);
    })
);

it.effect(
  "a waking annotation answers the note, not the card, and cannot override Later",
  () =>
    Effect.gen(function* respond() {
      const runtime = yield* startRuntime();
      const inbox = yield* runtime.personApi(person);
      const editor = yield* runtime.switchboardApi(switchboard);
      yield* runtime.step({
        actor: switchboard,
        at: 1000,
        send: open(),
        target: cardId,
      });
      yield* inbox.NoteDecision(cardId, note);
      yield* runtime.moveTo(2000);

      const { reply } = yield* editor.AnnotateDecision(cardId, {
        body: "Checked.",
        wake: true,
      });

      expect(reply.record?.personNotes?.[0]?.answeredAt).toBe(2000);
      expect(reply.record?.state).toBe("open");
      yield* inbox.NoteDecision(cardId, { ...note, idempotencyKey: "again" });
      yield* inbox.SnoozeDecision(cardId, { snoozedUntil: day + 2000 });

      const later = yield* editor.AnnotateDecision(cardId, {
        body: "Checked again.",
        wake: true,
      });

      expect(later.reply.record?.state).toBe("snoozed");
      expect(later.reply.record?.withDesk).toBeUndefined();
      expect(
        later.reply.record?.personNotes?.at(-1)?.answeredAt
      ).toBeUndefined();
      yield* editor.CloseDecision(cardId, { reason: "covered" });
      expect(
        (yield* inbox
          .NoteDecision(cardId, { ...note, idempotencyKey: "late" })
          .pipe(Effect.flip))._tag
      ).toBe("AlreadyClosed");
    })
);

it.effect("a late note keeps the existing answer and its release time", () =>
  Effect.gen(function* answered() {
    const runtime = yield* startRuntime();
    yield* runtime.step({
      actor: switchboard,
      at: 1000,
      send: open(),
      target: cardId,
    });
    const inbox = yield* runtime.personApi(person);
    const answer = yield* inbox.SubmitDecision(cardId, yield* submit());
    const { reply } = yield* inbox.NoteDecision(cardId, note);
    expect(reply.record?.state).toBe("answered");
    expect(reply.record?.answer).toEqual(answer.reply.record?.answer);
    expect(reply.record?.withDesk).toBeUndefined();
    expect(reply.record?.personNotes?.[0]?.body).toBe(note.body);
  })
);
