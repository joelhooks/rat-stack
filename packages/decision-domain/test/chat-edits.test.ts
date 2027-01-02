import { expect, it } from "@effect/vitest";
import { Arbitrary, Effect, Schema } from "effect";

import type { Card } from "../src/card-state.ts";
import { emptyCard, foldCard } from "../src/card-state.ts";
import { DecisionActor } from "../src/decision-actor.context.ts";
import { DecisionCard } from "../src/decision-card.aggregate.ts";
import { TakeBackEdit } from "../src/take-back-edit.command.ts";
import { PersonTap } from "../src/values.ts";
import { cardId, draft, open, submit } from "./fixture.ts";
import { desk, person, startRuntime, switchboard } from "./runtime.ts";

const actor = {
  ...person,
  sideChatTie: true,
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
  "a waiting card keeps its first chat across an edit and close, never an ordinary note",
  () =>
    Effect.gen(function* tieWaitingCard() {
      const runtime = yield* startRuntime();
      const inbox = yield* runtime.personApi(actor);
      yield* runtime.step({
        actor: switchboard,
        target,
        at: 1000,
        send: open({ need: "decision", sideChatRef: undefined }),
      });
      const tieSideChat = { environmentId: "env-1", threadId: "side-1" };

      const note = {
        body: "Check the draft",
        idempotencyKey: "check",
        cardRevision: 0,
        provenance: message("check"),
      };

      expect(
        yield* Effect.flip(inbox.NoteDecision(target, { ...note, tieSideChat }))
      ).toHaveProperty("_tag", "Incomplete");
      const waiting = yield* inbox.NoteDecision(target, note);
      const card = yield* Effect.fromNullishOr(waiting.reply.record);
      expect(card.sideChatRef).toBeUndefined();

      const input = {
        cardRevision: card.cardRevision,
        contentChangedAt: card.contentChangedAt,
        contentDigest: card.contentDigest,
        tieSideChat,
        provenance: message("edit"),
        note: "Change the summary",
        patch: { statusSummary: "Revised" },
      };

      const saved = yield* inbox.EditDecision(target, input);
      expect(saved.reply.record).toMatchObject({
        state: "snoozed",
        sideChatRef: tieSideChat,
        statusSummary: "Revised",
      });
      expect(yield* inbox.EditDecision(target, input)).toEqual(saved);

      const close = {
        ...note,
        cardRevision: 1,
        contentChangedAt: saved.reply.record?.contentChangedAt,
        idempotencyKey: "close",
        close: true,
        provenance: message("close"),
        tieSideChat,
      };

      const closed = yield* inbox.NoteDecision(target, close);
      expect(closed.reply.record).toMatchObject({
        state: "closed",
        sideChatRef: tieSideChat,
      });
      expect(yield* inbox.NoteDecision(target, close)).toEqual(closed);
      expect(closed.version).toBe(saved.version + 2);

      const disabled = yield* runtime.personApi({
        ...actor,
        sideChatTie: false,
      });

      expect(yield* disabled.EditDecision(target, input)).toEqual(closed);
      expect(yield* disabled.NoteDecision(target, close)).toEqual(closed);

      const rival = {
        ...close,
        tieSideChat: { ...tieSideChat, environmentId: "env-2" },
      };

      expect(
        yield* Effect.flip(inbox.NoteDecision(target, rival))
      ).toHaveProperty("_tag", "SideChatTaken");
    })
);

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

const seen = ({ cardRevision, contentDigest, contentChangedAt }: Card) => ({
  cardRevision,
  contentDigest,
  contentChangedAt,
});

const fields = ({
  title,
  statusSummary,
  facts,
  why,
  autoExpandContext,
  choices,
  suggest,
}: Card) => ({
  title,
  statusSummary,
  facts,
  why,
  autoExpandContext,
  choices,
  suggest,
});

it.effect(
  "a desk mark on the remaining choices cannot authorize a restored choice in chat",
  () =>
    Effect.gen(function* restoredChoice() {
      const runtime = yield* startRuntime();
      const inbox = yield* runtime.personApi(actor);
      const editor = yield* runtime.switchboardApi(switchboard);

      yield* runtime.step({
        actor: switchboard,
        target,
        at: 1000,
        send: open({
          need: "decision",
          choices: [...draft.choices, { value: "wipe", label: "Wipe" }],
        }),
      });

      const original = yield* Effect.fromNullishOr(
        (yield* runtime.cards.get(target)).record
      );

      const dropped = yield* inbox.EditDecision(target, {
        ...seen(original),
        provenance: message("drop"),
        note: "Drop wipe",
        patch: { dropChoice: "wipe" },
      });

      expect(dropped.reply.record?.choices).toEqual(draft.choices);

      const marked = yield* editor.TriageDecision(target, {
        personEditsSeen: 1,
        patch: { reversible },
      });

      const reviewed = yield* Effect.fromNullishOr(marked.reply.record);
      expect(reviewed.reversible).toEqual(reversible);

      const result = yield* inbox.TakeBackEdit(target, {
        ...seen(reviewed),
        provenance: message("restore"),
        note: "Bring wipe back",
        editMessageId: "drop",
      });

      const card = yield* Effect.fromNullishOr(result.reply.record);
      expect(card.choices).toEqual(original.choices);

      const answer = yield* submit({
        values: { choice: "wipe" },
        note: "Wipe",
        provenance: message("pick"),
        cardRevision: card.cardRevision,
        contentDigest: card.contentDigest,
      });

      expect(
        yield* runtime.step({ actor, target, at: 2000, send: answer })
      ).toBe("Incomplete");
      expect(card.reversible).toBeUndefined();
    })
);

const changes = Schema.Array(
  Schema.Struct({
    drop: Schema.Boolean,
    rename: Schema.Boolean,
    expand: Schema.Boolean,
    explain: Schema.Boolean,
  })
).check(Schema.isBetweenLength(1, 5));

it.effect.prop(
  "taking back a run restores every field in order without overwriting desk changes",
  {
    edits: Arbitrary.schema(changes),
    suggested: Schema.Boolean,
    context: Schema.Boolean,
    correct: Schema.Boolean,
  },
  ({ edits, suggested, context, correct }) =>
    Effect.gen(function* roundTrip() {
      const runtime = yield* startRuntime();
      const inbox = yield* runtime.personApi(actor);
      const editor = yield* runtime.switchboardApi(switchboard);

      const extras = edits.map((_, i) => ({
        value: `extra${i}`,
        label: `Option ${i}`,
      }));

      yield* runtime.step({
        actor: switchboard,
        target,
        at: 1000,
        send: open({
          need: "decision",
          reversible,
          choices: [draft.choices[0], ...extras, ...draft.choices.slice(1)],
          suggest: suggested ? "extra0" : undefined,
          why: context ? "Original" : undefined,
          facts: context ? [{ k: "Original", v: "Yes" }] : undefined,
        }),
      });

      let card = yield* Effect.fromNullishOr(
        (yield* runtime.cards.get(target)).record
      );

      const history: Card[] = [];

      for (const [i, change] of edits.entries()) {
        history.push(card);

        const patch = {
          title: change.rename ? `Question ${i}` : card.title,
          statusSummary: `Step ${i}`,
          autoExpandContext: change.expand,
          why: change.explain ? `Reason ${i}` : null,
          facts: change.explain ? [{ k: "Step", v: String(i) }] : null,
        };

        const result = yield* inbox.EditDecision(target, {
          ...seen(card),
          provenance: message(`edit${i}`),
          note: `Change ${i}`,
          patch: change.drop ? { ...patch, dropChoice: `extra${i}` } : patch,
        });

        card = yield* Effect.fromNullishOr(result.reply.record);
      }

      const moved = yield* editor.TriageDecision(target, {
        patch: {
          bucket: "waiting",
          rows: null,
          reversible,
          why: correct ? "Desk correction" : (card.why ?? null),
        },
      });

      card = yield* Effect.fromNullishOr(moved.reply.record);

      for (const [i, prior] of [...history.entries()].toReversed()) {
        const input = {
          ...seen(card),
          provenance: message(`back${i}`),
          note: "Put it back",
          editMessageId: `edit${i}`,
        };

        if (correct) {
          expect(
            yield* Effect.flip(inbox.TakeBackEdit(target, input))
          ).toHaveProperty("_tag", "SubmissionConflict");
          expect((yield* runtime.cards.get(target)).record?.why).toBe(
            "Desk correction"
          );

          return;
        }

        const saved = yield* inbox.TakeBackEdit(target, input);
        const restored = yield* Effect.fromNullishOr(saved.reply.record);
        expect(fields(restored)).toStrictEqual(fields(prior));
        expect(restored.bucket).toBe("waiting");
        expect(restored.rows).toBeUndefined();

        const needsReview = edits
          .slice(i)
          .some(({ rename, drop }) => rename || drop);

        expect(restored.reversible).toEqual(
          needsReview ? undefined : reversible
        );
        expect(restored.cardRevision).toBe(card.cardRevision + 1);
        expect(restored.personEdits).toHaveLength(2 * edits.length - i);
        expect(restored.personEdits?.at(-1)).toMatchObject({
          takesBack: input.editMessageId,
          note: input.note,
          saidInChat: input.provenance.saidInChat,
        });
        card = restored;
      }

      for (const editMessageId of ["back0", "edit0"]) {
        expect(
          yield* Effect.flip(
            inbox.TakeBackEdit(target, {
              ...seen(card),
              provenance: message("again"),
              note: "Again",
              editMessageId,
            })
          )
        ).toHaveProperty("_tag", "SubmissionConflict");
      }
    })
);

it.effect(
  "only the person can take back the latest edit; ordinary notes share messages but actions cannot",
  () =>
    Effect.gen(function* takeBack() {
      const runtime = yield* startRuntime();
      const inbox = yield* runtime.personApi(actor);
      yield* runtime.step({
        actor: switchboard,
        target,
        at: 1000,
        send: open({ need: "decision", reversible }),
      });

      const original = yield* Effect.fromNullishOr(
        (yield* runtime.cards.get(target)).record
      );

      const first = yield* inbox.EditDecision(target, {
        ...seen(original),
        provenance: message("first"),
        note: "Change",
        patch: { why: "First" },
      });

      const prior = yield* Effect.fromNullishOr(first.reply.record);

      const second = yield* inbox.EditDecision(target, {
        ...seen(prior),
        provenance: message("second"),
        note: "Change again",
        patch: { why: "Second" },
      });

      const card = yield* Effect.fromNullishOr(second.reply.record);

      const input = {
        ...seen(card),
        provenance: message("back"),
        note: "  Take that back  ",
        editMessageId: "second",
      };

      const other = DecisionActor.cases.SideChatAgent.make({
        decisionId: target,
        threadId: "side-1",
      });

      for (const caller of [desk(draft.ownerDesk), switchboard, other]) {
        expect(
          yield* runtime.step({
            actor: caller,
            at: 2000,
            target,
            send: new TakeBackEdit(input),
          })
        ).toBe("Unauthorized");
      }

      const off = yield* runtime.personApi(person);
      expect(
        yield* Effect.flip(off.TakeBackEdit(target, input))
      ).toHaveProperty("_tag", "Incomplete");

      for (const change of [
        { editMessageId: "first" },
        { provenance: message("first") },
        { cardRevision: 1 },
        { contentChangedAt: undefined },
        { contentDigest: "a".repeat(64) },
      ]) {
        expect(
          yield* Effect.flip(
            inbox.TakeBackEdit(target, { ...input, ...change })
          )
        ).toHaveProperty("_tag", "SubmissionConflict");
      }

      const note = {
        provenance: input.provenance,
        body: "Also hurry",
        cardRevision: card.cardRevision,
        idempotencyKey: "before",
      };

      yield* inbox.NoteDecision(target, note);
      const saved = yield* inbox.TakeBackEdit(target, input);
      expect(yield* inbox.TakeBackEdit(target, input)).toEqual(saved);
      const restored = yield* Effect.fromNullishOr(saved.reply.record);
      expect(restored.contentChangedAt).toBe(2000);
      expect(restored.reversible).toEqual(reversible);
      expect(restored.personEdits?.at(-1)).toMatchObject({
        at: 2000,
        note: input.note,
        before: { why: "Second" },
        after: { why: "First" },
      });
      const after = { ...note, ...seen(restored), idempotencyKey: "after" };
      const noted = yield* inbox.NoteDecision(target, after);
      expect(noted.reply.record?.personNotes).toHaveLength(2);
      expect(
        noted.reply.record?.personNotes?.some(
          (entry) => entry.saidInChat !== undefined
        )
      ).toBe(false);
      expect(
        yield* Effect.flip(
          inbox.NoteDecision(target, {
            ...after,
            close: true,
            idempotencyKey: "close",
          })
        )
      ).toHaveProperty("_tag", "SubmissionConflict");
      const used = { ...input, ...seen(restored), editMessageId: "first" };
      expect(
        yield* Effect.flip(inbox.TakeBackEdit(target, used))
      ).toHaveProperty("_tag", "SubmissionConflict");
      expect(
        yield* Effect.flip(
          inbox.EditDecision(target, {
            ...seen(restored),
            provenance: input.provenance,
            note: "Edit",
            patch: { why: "Again" },
          })
        )
      ).toHaveProperty("_tag", "SubmissionConflict");
      const step = { actor, target, at: 3000 };

      const stale = yield* submit({
        cardRevision: card.cardRevision,
        submissionKey: "old",
      });

      expect(yield* runtime.step({ ...step, send: stale })).toBe(
        "SubmissionConflict"
      );
      expect(
        yield* runtime.step({
          ...step,
          send: yield* submit({
            cardRevision: restored.cardRevision,
            provenance: input.provenance,
          }),
        })
      ).toBe("SubmissionConflict");
      const answer = yield* submit({ cardRevision: restored.cardRevision });
      expect(yield* runtime.step({ ...step, send: answer })).toBe("changed");
      expect(
        yield* Effect.flip(
          inbox.TakeBackEdit(target, { ...used, provenance: message("new") })
        )
      ).toHaveProperty("_tag", "AlreadyClosed");
      yield* inbox.UndoDecision(target, {
        submissionKey: answer.submissionKey,
      });
      expect(yield* runtime.step({ ...step, send: stale })).toBe(
        "SubmissionConflict"
      );
    })
);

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

      const editor = yield* runtime.switchboardApi(switchboard);
      yield* editor.TriageDecision(target, { patch: { sideChatRef: null } });
      const unbound = yield* runtime.cards.get(target);
      expect(unbound.record?.sideChatRef).toBeUndefined();

      const tieSideChat = { environmentId: "env-1", threadId: "side-1" };

      for (const [client, provenance, words, reason] of [
        [
          yield* runtime.personApi({ ...person, sideChatTie: true }),
          message("new"),
          "Change this",
          "Incomplete",
        ],
        [
          yield* runtime.personApi({ ...actor, sideChatTie: false }),
          message("new"),
          "Change this",
          "Incomplete",
        ],
        [inbox, message("used"), "Change this", "SubmissionConflict"],
        [inbox, message("new"), "  ", "Incomplete"],
      ] as const) {
        expect(
          yield* Effect.flip(
            client.EditDecision(target, {
              ...edit,
              provenance,
              note: words,
              tieSideChat,
            })
          )
        ).toHaveProperty("_tag", reason);
        expect(yield* runtime.cards.get(target)).toEqual(unbound);
        expect(
          yield* Effect.flip(
            client.NoteDecision(target, {
              ...close,
              provenance,
              body: words,
              tieSideChat,
            })
          )
        ).toHaveProperty("_tag", reason);
        expect(yield* runtime.cards.get(target)).toEqual(unbound);
      }

      yield* editor.TriageDecision(target, {
        patch: { sideChatRef: tieSideChat },
      });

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
