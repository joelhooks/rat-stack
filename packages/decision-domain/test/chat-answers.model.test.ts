import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { emptyCard, foldCard } from "../src/card-state.ts";
import { DecisionActor } from "../src/decision-actor.context.ts";
import { DecisionCard } from "../src/decision-card.aggregate.ts";
import { liveCardEvent } from "../src/inbox-stream.ts";
import { rule } from "../src/ruling.ts";
import { UndoDecision } from "../src/undo-decision.command.ts";
import { PersonTap } from "../src/values.ts";
import { cardId, open, submit } from "./fixture.ts";
import { person, startRuntime, switchboard } from "./runtime.ts";

it.effect(
  "reversibility changes the chat clock without invalidating a tap or answering a note",
  () =>
    Effect.gen(function* metadata() {
      const runtime = yield* startRuntime();
      const editor = yield* runtime.switchboardApi(switchboard);
      const inbox = yield* runtime.personApi(person);
      yield* runtime.step({
        target: cardId,
        actor: switchboard,
        at: 1000,
        send: open({ need: "decision" }),
      });

      const before = yield* Effect.fromNullishOr(
        (yield* runtime.cards.get(cardId)).record
      );

      expect(before.contentChangedAt).toBe(1000);
      yield* runtime.moveTo(2000);

      const waiting = yield* inbox.NoteDecision(cardId, {
        body: "Check this",
        idempotencyKey: "check",
        cardRevision: 0,
        provenance: PersonTap.make({ surface: "phone", receiptId: "tap" }),
      });

      yield* runtime.moveTo(3000);

      const result = yield* editor.TriageDecision(cardId, {
        patch: { reversible: { value: true, why: "Restorable" } },
      });

      const after = yield* Effect.fromNullishOr(result.reply.record);
      expect(after.withDesk).toEqual(waiting.reply.record?.withDesk);
      expect(after.contentChangedAt).toBe(3000);
      expect(after.cardRevision).toBe(before.cardRevision);
      expect(after.contentDigest).toBe(before.contentDigest);
      yield* runtime.moveTo(4000);

      const moved = yield* editor.TriageDecision(cardId, {
        patch: { bucket: "waiting" },
      });

      expect(moved.reply.record?.contentChangedAt).toBe(3000);
      expect(
        yield* runtime.step({
          target: cardId,
          at: 5000,
          actor: person,
          send: yield* submit(),
        })
      ).toBe("changed");
    })
);

const eventWire = Schema.fromJsonString(
  Schema.Union(DecisionCard.definition.events)
);

const encodeEvent = Schema.encodeEffect(eventWire);

const decodeEvent = Schema.decodeUnknownEffect(eventWire);

const actor = { ...person, sideChatAnswers: true, sideChatTie: true };

const saidInChat = {
  threadId: "side-1",
  messageId: "message-1",
  delegated: true,
};

const provenance = PersonTap.make({
  receiptId: "receipt",
  surface: "side-chat",
  saidInChat,
});

const reversible = { value: true, why: "Can undo" };

const target = cardId;

it.effect(
  "the first chat answer ties an unbound card once, only on success",
  () =>
    Effect.gen(function* firstChat() {
      const runtime = yield* startRuntime();
      yield* runtime.step({
        actor: switchboard,
        at: 1000,
        target,
        send: open({ need: "decision", reversible, sideChatRef: undefined }),
      });

      const tieSideChat = {
        environmentId: "env-1",
        threadId: saidInChat.threadId,
      };

      const step = { actor, at: 2000, target };
      const before = yield* runtime.cards.get(target);
      expect(
        yield* runtime.step({ ...step, send: yield* submit({ provenance }) })
      ).toBe("Incomplete");
      const inbox = yield* runtime.personApi(actor);

      for (const send of [
        yield* submit({ tieSideChat }),
        yield* submit({ tieSideChat, provenance, note: "  " }),
        yield* submit({
          tieSideChat,
          provenance: PersonTap.make({
            surface: "side-chat",
            receiptId: "empty",
          }),
        }),
        yield* submit({
          tieSideChat: { ...tieSideChat, threadId: "other" },
          provenance,
        }),
        yield* submit({
          tieSideChat,
          provenance,
          values: { choice: "absent" },
        }),
      ]) {
        const refusal = yield* Effect.flip(inbox.SubmitDecision(target, send));
        expect(refusal).toHaveProperty("_tag", "Incomplete");
        expect(refusal).toHaveProperty("record", before.record);
        expect(yield* runtime.cards.get(target)).toEqual(before);
      }

      const send = yield* submit({ tieSideChat, provenance });
      expect(
        yield* runtime.step({
          ...step,
          actor: { ...person, sideChatTie: true },
          send,
        })
      ).toBe("Incomplete");
      expect(yield* runtime.cards.get(target)).toEqual(before);
      const tiesOff = { ...actor, sideChatTie: false };
      expect(yield* runtime.step({ ...step, actor: tiesOff, send })).toBe(
        "Incomplete"
      );
      expect(yield* runtime.cards.get(target)).toEqual(before);
      expect(yield* runtime.step({ ...step, send })).toBe("changed");
      const saved = yield* runtime.cards.get(target);
      expect(saved.record).toMatchObject({
        state: "answered",
        sideChatRef: tieSideChat,
        cardRevision: 0,
        contentChangedAt: 1000,
        contentDigest: send.contentDigest,
      });

      const chat = yield* runtime.sideChatApi(
        DecisionActor.cases.SideChatAgent.make({
          decisionId: target,
          threadId: tieSideChat.threadId,
        })
      );

      expect(
        (yield* chat.GetDecision({ decisionId: target })).sideChatRef
      ).toEqual(tieSideChat);
      expect(saved.answerableFrom).toBe(before.answerableFrom);
      expect(yield* runtime.step({ ...step, send })).toBe("unchanged");
      expect(yield* runtime.step({ ...step, actor: tiesOff, send })).toBe(
        "unchanged"
      );
      expect(yield* runtime.cards.get(target)).toEqual(saved);
      expect(
        runtime.rows.flatMap(({ event }) => liveCardEvent(event._tag) ?? [])
      ).toEqual(["DecisionOpened", "DecisionAnswered"]);
      expect(runtime.rows.map(({ event }) => event._tag)).toEqual([
        "DecisionOpened",
        "SideChatTied",
        "DecisionAnswered",
      ]);

      for (const other of [
        { ...tieSideChat, environmentId: "env-2" },
        { ...tieSideChat, threadId: "other" },
      ]) {
        const rival = yield* submit({
          submissionKey: "rival",
          tieSideChat: other,
          provenance: PersonTap.make({
            ...provenance,
            saidInChat: {
              ...saidInChat,
              threadId: other.threadId,
              messageId: "rival",
            },
          }),
        });

        expect(yield* runtime.step({ ...step, send: rival })).toBe(
          "SideChatTaken"
        );
        expect(yield* runtime.cards.get(target)).toEqual(saved);
      }

      yield* runtime.step({
        ...step,
        send: new UndoDecision({ submissionKey: send.submissionKey }),
      });
      expect((yield* runtime.cards.get(target)).record?.sideChatRef).toEqual(
        tieSideChat
      );

      const reused = yield* submit({
        provenance,
        cardRevision: 1,
        submissionKey: "reuse",
      });

      expect(
        yield* runtime.step({ ...step, actor: tiesOff, send: reused })
      ).toBe("SubmissionConflict");

      yield* inbox.SleepForInvestigation(target, {
        sideChatRef: { ...tieSideChat, threadId: "replacement" },
      });
      expect(yield* runtime.step({ ...step, send })).toBe("unchanged");
      expect(
        yield* Effect.flip(chat.GetDecision({ decisionId: target }))
      ).toHaveProperty("_tag", "Unauthorized");

      const stale = yield* submit({
        tieSideChat,
        provenance,
        submissionKey: send.submissionKey,
        note: "Different words",
      });

      expect(
        yield* runtime.step({ ...step, actor: tiesOff, send: stale })
      ).toBe("Incomplete");
      expect(yield* runtime.step({ ...step, send: stale })).toBe(
        "SideChatTaken"
      );
    })
);

it.effect(
  "only a fresh Switchboard mark carries over to a different question or guard class",
  () =>
    Effect.gen(function* changedQuestion() {
      const runtime = yield* startRuntime();
      const editor = yield* runtime.switchboardApi(switchboard);
      yield* runtime.step({
        actor: switchboard,
        target,
        at: 1000,
        send: open({ need: "decision", reversible }),
      });

      const context = yield* editor.TriageDecision(target, {
        patch: {
          statusSummary: "Ready",
          facts: [{ k: "Who", v: "Editor" }],
          why: "Updated",
          suggest: "approve",
          bucket: "waiting",
        },
      });

      expect(context.reply.record?.reversible).toEqual(reversible);

      const changed = yield* editor.TriageDecision(target, {
        patch: { title: "Replace the draft" },
      });

      expect(changed.reply.record?.reversible).toBeUndefined();

      const confirmed = yield* editor.TriageDecision(target, {
        patch: {
          title: "Save as a copy",
          guard: { class: "send", specifics: "Review" },
          reversible,
        },
      });

      expect(confirmed.reply.record?.reversible).toEqual(reversible);

      const guarded = yield* editor.TriageDecision(target, {
        patch: { guard: { class: "money", specifics: "Review" } },
      });

      expect(guarded.reply.record?.contentDigest).toBe(
        confirmed.reply.record?.contentDigest
      );
      expect(guarded.reply.record?.reversible).toBeUndefined();
    })
);

for (const noted of [false, true]) {
  it.effect(
    `a person can answer during ${noted ? "a desk wait" : "an investigation"} and a late chat cannot reopen it`,
    () =>
      Effect.gen(function* sleeping() {
        const runtime = yield* startRuntime();
        const inbox = yield* runtime.personApi(person);
        const editor = yield* runtime.switchboardApi(switchboard);
        yield* runtime.step({
          actor: switchboard,
          target,
          at: 1000,
          send: open({ need: "decision", sideChatRef: undefined }),
        });
        const { threadId } = saidInChat;
        yield* inbox.SleepForInvestigation(target, {
          sideChatRef: { environmentId: "env", threadId },
        });
        yield* editor.TriageDecision(target, { patch: { reversible } });

        if (noted) {
          yield* inbox.NoteDecision(target, {
            body: "Ask first",
            idempotencyKey: "question",
            cardRevision: 0,
            provenance: PersonTap.make({ surface: "t3", receiptId: "tap" }),
          });
        }

        const before = yield* Effect.fromNullishOr(
          (yield* runtime.cards.get(target)).record
        );

        expect(before.state).toBe("snoozed");
        expect(before.snoozeReason).toBe(noted ? "later" : "investigating");

        const send = yield* submit({
          provenance,
          cardRevision: before.cardRevision,
          contentDigest: before.contentDigest,
        });

        expect(yield* runtime.step({ actor, target, at: 2000, send })).toBe(
          "changed"
        );

        const after = yield* Effect.fromNullishOr(
          (yield* runtime.cards.get(target)).record
        );

        expect(after.state).toBe("answered");
        expect(after.snoozedUntil).toBeUndefined();
        expect(after.withDesk).toBeUndefined();
        expect(after.answer?.executableAt).toBe(62_000);

        const agent = yield* runtime.sideChatApi(
          DecisionActor.cases.SideChatAgent.make({
            decisionId: target,
            threadId,
          })
        );

        yield* runtime.moveTo(3000);
        expect(
          yield* Effect.flip(
            agent.WakeDecision(target, {
              summary: "done",
              idempotencyKey: "late",
            })
          )
        ).toHaveProperty("_tag", "AlreadyClosed");
        yield* runtime.moveTo(90_000_000);
        expect((yield* runtime.cards.get(target)).record?.state).toBe(
          "answered"
        );
        expect(runtime.wakes).toHaveLength(1);
      })
  );
}

it.effect(
  "a tie cannot turn an approval or hands-on request into a chat decision",
  () =>
    Effect.gen(function* needsTap() {
      for (const need of ["approval", "hands"] as const) {
        const runtime = yield* startRuntime();
        yield* runtime.step({
          actor: switchboard,
          target,
          at: 1000,
          send: open({ need, reversible, sideChatRef: undefined }),
        });
        const before = yield* runtime.cards.get(target);

        const send = yield* submit({
          provenance,
          tieSideChat: {
            environmentId: "env-1",
            threadId: saidInChat.threadId,
          },
        });

        expect(yield* runtime.step({ actor, target, at: 2000, send })).toBe(
          "Incomplete"
        );
        expect(yield* runtime.cards.get(target)).toEqual(before);
      }
    })
);

it.effect.prop(
  "only enabled, reversible, unguarded decisions take words from the bound chat",
  {
    enabled: Schema.Boolean,
    guarded: Schema.Boolean,
    need: Schema.Literals(["decision", "approval", "hands"]),
    permission: Schema.Literals(["missing", "yes", "no"]),
  },
  ({ enabled, guarded, need, permission }) =>
    Effect.gen(function* eligibility() {
      const runtime = yield* startRuntime();
      yield* runtime.step({
        actor: switchboard,
        target,
        at: 1000,
        send: open({
          need,
          guard: guarded ? { class: "money", specifics: "Spend" } : undefined,
          reversible:
            permission === "missing"
              ? undefined
              : { ...reversible, value: permission === "yes" },
        }),
      });

      const record = yield* Effect.fromNullishOr(
        (yield* runtime.cards.get(target)).record
      );

      const send = yield* submit({
        provenance,
        guardSeen: record.specificsHash,
        contentDigest: record.contentDigest,
      });

      const outcome = yield* runtime.step({
        target,
        actor: enabled ? actor : person,
        send,
        at: 2000,
      });

      expect(outcome).toBe(
        enabled && !guarded && need === "decision" && permission === "yes"
          ? "changed"
          : "Incomplete"
      );
    })
);

it.effect("a message survives undo and only identical retries succeed", () =>
  Effect.gen(function* retries() {
    const runtime = yield* startRuntime();
    yield* runtime.step({
      actor: switchboard,
      target,
      at: 1000,
      send: open({ need: "decision", reversible }),
    });
    const send = yield* submit({ provenance });
    const step = { actor, target, at: 2000, send };

    for (const invalid of [
      { provenance: { ...provenance, saidInChat: undefined } },
      { provenance: { ...provenance, surface: "phone" } },
      {
        provenance: {
          ...provenance,
          saidInChat: { ...saidInChat, threadId: "other" },
        },
      },
      { provenance, note: " " },
    ]) {
      expect(
        yield* runtime.step({ ...step, send: yield* submit(invalid) })
      ).toBe("Incomplete");
    }

    expect(yield* runtime.step(step)).toBe("changed");
    expect(yield* runtime.step(step)).toBe("unchanged");

    for (const changed of [
      { receiptId: "another" },
      { saidInChat: { ...saidInChat, delegated: false } },
      { saidInChat: { ...saidInChat, messageId: "another" } },
    ]) {
      expect(
        yield* runtime.step({
          ...step,
          send: yield* submit({ provenance: { ...provenance, ...changed } }),
        })
      ).toBe("SubmissionConflict");
    }

    expect(
      yield* runtime.step({
        actor: person,
        target,
        at: 61_999,
        send: new UndoDecision({ submissionKey: send.submissionKey }),
      })
    ).toBe("changed");

    const cardRevision =
      (yield* runtime.cards.get(target)).record?.cardRevision ?? 0;

    expect(
      yield* runtime.step({
        ...step,
        at: 62_000,
        send: yield* submit({ cardRevision, provenance, submissionKey: "new" }),
      })
    ).toBe("SubmissionConflict");
    let replay = emptyCard;

    for (const row of runtime.rows) {
      replay = foldCard(
        replay,
        yield* decodeEvent(yield* encodeEvent(row.event)),
        { id: target }
      );
    }

    const restored = yield* Effect.fromNullishOr(replay.record);
    expect(restored.state).toBe("open");

    const retry = { cardRevision: restored.cardRevision, submissionKey: "new" };

    const fresh = PersonTap.make({
      ...provenance,
      saidInChat: { ...saidInChat, messageId: "unused" },
    });

    expect(
      yield* rule(
        replay,
        restored,
        yield* submit({ ...retry, provenance: fresh }),
        fresh,
        62_000,
        actor
      )
    ).toHaveLength(1);

    const refusal = yield* Effect.flip(
      rule(
        replay,
        restored,
        yield* submit({ ...retry, provenance }),
        provenance,
        62_000,
        actor
      )
    );

    expect(refusal).toHaveProperty("_tag", "SubmissionConflict");
    expect(yield* runtime.step({ ...step, at: 63_000 })).toBe("unchanged");
    expect(runtime.wakes).toEqual([]);
  })
);

for (const undoForMs of [10_000, 90_000]) {
  it.effect(`chat release respects the longer of 60s and ${undoForMs}ms`, () =>
    Effect.gen(function* release() {
      const runtime = yield* startRuntime();
      yield* runtime.step({
        actor: switchboard,
        target,
        at: 1000,
        send: open({ need: "decision", reversible, undoForMs }),
      });
      expect(
        yield* runtime.step({
          target,
          actor,
          at: 2000,
          send: yield* submit({ provenance }),
        })
      ).toBe("changed");
      const due = 2000 + Math.max(60_000, undoForMs);
      yield* runtime.moveTo(due - 1);
      expect(runtime.wakes).toEqual([]);
      yield* runtime.moveTo(due);
      expect(runtime.wakes).toHaveLength(1);
    })
  );
}
