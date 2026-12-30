import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { emptyCard, foldCard } from "../src/card-state.ts";
import { DecisionActor } from "../src/decision-actor.context.ts";
import { DecisionCard } from "../src/decision-card.aggregate.ts";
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

const actor = { ...person, sideChatAnswers: true };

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
        actor.personId,
        true
      )
    ).toHaveLength(1);

    const refusal = yield* Effect.flip(
      rule(
        replay,
        restored,
        yield* submit({ ...retry, provenance }),
        provenance,
        62_000,
        actor.personId,
        true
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
