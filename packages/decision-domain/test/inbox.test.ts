import * as Domain from "@alchemy.run/domain";
import { toToolkit } from "@alchemy.run/domain/Ai";
import { expect, it } from "@effect/vitest";
import { Effect, Exit, Option, Predicate, Schema } from "effect";

import { authorizeRead } from "../src/authority.ts";
import {
  coldExportOf,
  decodeColdExport,
  encodeColdExport,
} from "../src/cold-export.ts";
import { DecisionActor } from "../src/decision-actor.context.ts";
import { DecisionAnswered } from "../src/decision-answered.event.ts";
import { toDecision, toDecisionRecord } from "../src/decision-card-bridge.ts";
import { DecisionDomain } from "../src/decision-domain.model.ts";
import { DeskApi } from "../src/desk-api.api.ts";
import {
  bulletinFrame,
  cardFrame,
  InboxStreamFrame,
  needsResync,
  resyncFrame,
} from "../src/inbox-stream.ts";
import { countInbox } from "../src/inbox.ts";
import { PersonApi } from "../src/person-api.api.ts";
import { ProposeDecision } from "../src/propose-decision.command.ts";
import { ReleaseAnswer } from "../src/release-answer.command.ts";
import { SideChatApi, sideChatTools } from "../src/side-chat-api.api.ts";
import { SleepForInvestigation } from "../src/sleep-for-investigation.command.ts";
import { SubmitDecision } from "../src/submit-decision.command.ts";
import { SwitchboardApi } from "../src/switchboard-api.api.ts";
import { TriageDecision } from "../src/triage-decision.command.ts";
import { UndoDecision } from "../src/undo-decision.command.ts";
import { DecisionId } from "../src/values.ts";
import { cardId, draft, open, submit } from "./fixture.ts";
import { desk, person, startRuntime, switchboard } from "./runtime.ts";

const press = desk("press");

const garden = desk("garden");

const { ownerDesk: _ownerDesk, sideChatRef: _side, ...proposal } = draft;

const isAnswered = Schema.is(DecisionAnswered);

it("the model is well defined", () => {
  expect(Domain.verify(DecisionDomain)).toEqual([]);
});

it.effect("an answer carries the labels the person saw and their note", () =>
  Effect.gen(function* labels() {
    const runtime = yield* startRuntime();
    const send = yield* submit();
    yield* runtime.step({
      actor: switchboard,
      at: 1000,
      send: open(),
      target: cardId,
    });
    yield* runtime.step({ actor: person, at: 2000, send, target: cardId });

    const answered = runtime.rows.map(({ event }) => event).find(isAnswered);

    expect(answered).toMatchObject({
      answeredBy: "person-1",
      cardId: "card-1",
      cardRevision: 0,
      executableAt: 12_000,
      note: "Ship {{name}}'s version.",
      provenance: { receiptId: "receipt-1", surface: "web" },
      rows: { intro: { label: "Cut it", value: "cut" } },
      submissionKey: "a1",
      submittedAt: 2000,
      values: {
        choice: {
          label: "Approve",
          receiptLabel: "Approved",
          value: "approve",
        },
      },
    });
  })
);

it.effect("a refused answer comes back with the card as it is now", () =>
  Effect.gen(function* latest() {
    const runtime = yield* startRuntime();
    const answer = yield* submit();
    yield* runtime.step({
      actor: switchboard,
      at: 1000,
      send: open(),
      target: cardId,
    });
    const editor = yield* runtime.switchboardApi(switchboard);

    const edited = yield* editor.TriageDecision(cardId, {
      patch: { title: "Publish it today" },
    });

    expect(edited.reply.heldBucket).toBeNull();

    const inbox = yield* runtime.personApi(person);

    const refused = yield* inbox
      .SubmitDecision(cardId, answer)
      .pipe(Effect.flip);

    expect(refused._tag).toBe("ChoicesChanged");
    expect(refused).toMatchObject({
      record: { cardRevision: 1, title: "Publish it today" },
    });
  })
);

it.effect(
  "unverified chat and terminal tags cannot replace person provenance",
  () =>
    Effect.gen(function* words() {
      const answer = yield* submit();
      const wire = Schema.fromJsonString(SubmitDecision);
      const text = yield* Schema.encodeEffect(wire)(answer);
      const decode = Schema.decodeEffect(wire);
      expect(yield* decode(text)).toEqual(answer);

      for (const spoken of ["T3ChatRuling", "TerminalRuling"]) {
        const refused = yield* Effect.exit(
          decode(text.replace("PersonTap", spoken))
        );

        expect(Exit.isFailure(refused)).toBe(true);
      }

      const served = [PersonApi, SwitchboardApi, DeskApi, SideChatApi].map(
        ({ apiName, commands }) => ({
          answers: commands.some(({ tag }) =>
            ["SubmitDecision", "UndoDecision"].includes(tag)
          ),
          apiName,
        })
      );

      expect(served.filter(({ answers }) => answers)).toEqual([
        { answers: true, apiName: "DecisionPersonApi" },
      ]);
    })
);

it.effect(
  "a side chat reads, notes and wakes its own card and nothing else",
  () =>
    Effect.gen(function* sideChat() {
      const runtime = yield* startRuntime();
      const other = DecisionId.make("card-2");

      for (const [target, threadId] of [
        [cardId, "side-1"],
        [other, "side-2"],
      ] as const) {
        yield* runtime.step({
          actor: switchboard,
          at: 1000,
          send: open(),
          target,
        });

        yield* runtime.step({
          actor: person,
          at: 2000,
          send: new SleepForInvestigation({
            sideChatRef: { environmentId: "env-1", threadId },
          }),
          target,
        });
      }

      const inbox = yield* runtime.personApi(person);
      expect(yield* inbox.GetCounts({})).toMatchObject({ urgent: 0 });

      const agent = DecisionActor.cases.SideChatAgent.make({
        decisionId: cardId,
        threadId: "side-1",
      });

      const chat = yield* runtime.sideChatApi(agent);
      const before = yield* chat.GetDecision({ decisionId: cardId });
      expect(before.snoozeReason).toBe("investigating");

      const { reply } = yield* chat.AnnotateDecision(cardId, {
        body: "{{name}} already sent it.",
        wake: true,
      });

      expect(reply.record).toMatchObject({
        bucket: "urgent",
        contentDigest: before.contentDigest,
        notes: [
          { author: { threadId: "side-1" }, body: "{{name}} already sent it." },
        ],
        state: "open",
      });
      yield* runtime.moveTo(3000);
      expect(yield* inbox.GetCounts({})).toMatchObject({ urgent: 1 });
      expect(runtime.rows.map(({ event }) => event._tag)).toContain(
        "DecisionWoken"
      );

      const asPerson = yield* runtime.personApi(agent);
      const asSwitchboard = yield* runtime.switchboardApi(agent);
      const answer = yield* submit();

      const refusals = yield* Effect.all([
        Effect.flip(chat.GetDecision({ decisionId: other })),
        Effect.flip(chat.AnnotateDecision(other, { body: "Hi.", wake: true })),
        Effect.flip(chat.WakeDecision(other, {})),
        Effect.flip(asPerson.SubmitDecision(cardId, answer)),
        Effect.flip(asPerson.UndoDecision(cardId, { submissionKey: "a1" })),
        Effect.flip(asPerson.ListInbox({})),
        Effect.flip(asSwitchboard.CloseDecision(cardId, { reason: "covered" })),
        Effect.flip(asSwitchboard.OpenDecision(cardId, {})),
      ]);

      expect(refusals.map(({ _tag }) => _tag)).toEqual(
        refusals.map(() => "Unauthorized")
      );
      const { record } = yield* runtime.cards.get(other);
      expect(record).toMatchObject({ notes: [], state: "snoozed" });
      expect(runtime.rows.some(({ event }) => isAnswered(event))).toBe(false);
    })
);

it.effect("a release that fires late for an undone answer does nothing", () =>
  Effect.gen(function* lateRelease() {
    const runtime = yield* startRuntime();
    const first = yield* submit();
    const second = yield* submit({ cardRevision: 1, submissionKey: "b1" });
    const sent = { actor: person, target: cardId };
    yield* runtime.step({
      ...sent,
      actor: switchboard,
      at: 1000,
      send: open(),
    });
    yield* runtime.step({ ...sent, at: 2000, send: first });
    yield* runtime.step({
      ...sent,
      at: 3000,
      send: new UndoDecision({ submissionKey: "a1" }),
    });
    yield* runtime.step({ ...sent, at: 4000, send: second });

    const early = yield* runtime.cards.send(
      cardId,
      new ReleaseAnswer({ submissionKey: "b1" })
    );

    expect(early.events).toEqual([]);
    runtime.clock.now = 14_000;

    const stale = yield* runtime.cards.send(
      cardId,
      new ReleaseAnswer({ submissionKey: "a1" })
    );

    expect(stale.events).toEqual([]);
    yield* runtime.moveTo(14_000);
    expect(runtime.wakes.map(({ submissionKey }) => submissionKey)).toEqual([
      "b1",
    ]);
  })
);

it("a side chat gets exactly three tools", () => {
  const { toolkit } = toToolkit(SideChatApi, { expose: sideChatTools });

  expect(Object.keys(toolkit.tools).toSorted()).toEqual([
    "decision_AnnotateDecision_send",
    "decision_GetDecision_ask",
    "decision_WakeDecision_send",
  ]);
});

it.effect("a held bucket is reported and never silent", () =>
  Effect.gen(function* held() {
    const runtime = yield* startRuntime();
    yield* runtime.step({
      actor: switchboard,
      at: 1000,
      send: open(),
      target: cardId,
    });
    const inbox = yield* runtime.personApi(person);
    yield* inbox.RetierDecision(cardId, { bucket: "someday" });
    const editor = yield* runtime.switchboardApi(switchboard);

    const { reply } = yield* editor.TriageDecision(cardId, {
      patch: { bucket: "urgent" },
    });

    expect(reply).toMatchObject({
      heldBucket: "urgent",
      record: { bucket: "someday", personBucketPin: true },
    });
  })
);

it.effect(
  "opening a desk proposal does not endorse its reversibility claim",
  () =>
    Effect.gen(function* proposalMark() {
      const runtime = yield* startRuntime();
      const owner = yield* runtime.deskApi(press);
      const editor = yield* runtime.switchboardApi(switchboard);

      const proposed = yield* owner.ProposeDecision(cardId, {
        card: { ...proposal, reversible: { value: true, why: "Desk says so" } },
      });

      const opened = yield* editor.OpenDecision(cardId, {});
      expect(opened.reply.record?.reversible).toBeUndefined();
      expect(proposed.reply.record?.reversible).toBeUndefined();
    })
);

it.effect("each caller reads only what they may see", () =>
  Effect.gen(function* reads() {
    const runtime = yield* startRuntime();
    yield* runtime.step({
      actor: press,
      at: 1000,
      send: new ProposeDecision({ card: proposal }),
      target: cardId,
    });

    const inbox = yield* runtime.personApi(person);
    const asPerson = yield* runtime.deskApi(person);
    const owner = yield* runtime.deskApi(press);
    const stranger = yield* runtime.deskApi(garden);
    const editor = yield* runtime.switchboardApi(switchboard);
    const deskAsEditor = yield* runtime.switchboardApi(press);
    const all = { take: 10 };

    expect((yield* editor.ListProposals({}, all)).entries).toHaveLength(1);
    expect((yield* owner.ListProposals({}, all)).entries).toHaveLength(1);
    expect((yield* stranger.ListProposals({}, all)).entries).toEqual([]);
    expect((yield* inbox.ListInbox({}, all)).entries).toEqual([]);
    expect(yield* owner.GetDecision({ decisionId: cardId })).toMatchObject({
      ownerDesk: "press",
      state: "proposed",
    });

    const refusals = yield* Effect.all([
      Effect.flip(inbox.GetDecision({ decisionId: cardId })),
      Effect.flip(stranger.GetDecision({ decisionId: cardId })),
      Effect.flip(asPerson.ListProposals({}, all)),
      Effect.flip(deskAsEditor.GetCounts({})),
      Effect.flip(deskAsEditor.ListBulletins({}, all)),
      Effect.flip(authorizeRead("ListInbox")),
    ]);

    expect(refusals.map(({ _tag }) => _tag)).toEqual([
      "NotFound",
      "Unauthorized",
      "Unauthorized",
      "Unauthorized",
      "Unauthorized",
      "Unauthorized",
    ]);
    expect(refusals).toMatchObject([
      { record: null },
      { reason: "scope", record: null },
      { reason: "principal", record: null },
      { reason: "principal", record: null },
      { reason: "principal", record: null },
      { reason: "unauthenticated", record: null },
    ]);
    yield* editor.OpenDecision(cardId, {});
    yield* runtime.moveTo(2000);
    expect((yield* owner.ListInbox({}, all)).entries).toHaveLength(1);
    expect((yield* stranger.ListInbox({}, all)).entries).toEqual([]);
  })
);

it.effect("pages run most urgent first, then oldest, with no repeats", () =>
  Effect.gen(function* pages() {
    const runtime = yield* startRuntime();

    for (const [index, bucket] of (
      ["someday", "urgent", "waiting", "urgent", "waiting"] as const
    ).entries()) {
      yield* runtime.step({
        actor: switchboard,
        at: 1000 + index,
        send: open({ bucket }),
        target: DecisionId.make(`card-${index}`),
      });
    }

    const inbox = yield* runtime.personApi(person);
    const first = yield* inbox.ListInbox({}, { take: 2 });
    expect(first.cursor).not.toBeNull();

    const rest = yield* inbox.ListInbox(
      {},
      { after: first.cursor ?? "", take: 10 }
    );

    expect([...first.entries, ...rest.entries].map(({ id }) => id)).toEqual([
      "card-1",
      "card-3",
      "card-2",
      "card-4",
      "card-0",
    ]);
    expect(rest.cursor).toBeNull();
  })
);

it.effect("replaying the log into an empty index restores the inbox", () =>
  Effect.gen(function* replay() {
    const runtime = yield* startRuntime();
    const send = yield* submit();
    yield* runtime.step({
      actor: switchboard,
      at: 1000,
      send: open(),
      target: cardId,
    });
    yield* runtime.step({ actor: person, at: 2000, send, target: cardId });
    yield* runtime.moveTo(20_000);

    const { cards, service, wipe } = runtime.memory;
    const before = yield* cards;
    const { record } = yield* runtime.cards.get(cardId);
    expect(before).toEqual([record]);

    yield* wipe;
    expect(yield* cards).toEqual([]);
    yield* service.recordCards(runtime.rows);
    yield* service.recordCards(runtime.rows);
    expect(yield* cards).toEqual(before);

    const [first] = runtime.rows;

    if (first === undefined) {
      return yield* Effect.die(new Error("the log is empty"));
    }

    const divergent = yield* service
      .recordCards(runtime.rows.map((row) => ({ ...row, event: first.event })))
      .pipe(Effect.flip);

    expect(divergent._tag).toBe("InvalidInboxInput");

    return yield* Effect.void;
  })
);

it.effect("stream frames never show a proposal", () =>
  Effect.gen(function* frames() {
    const runtime = yield* startRuntime();
    yield* runtime.step({
      actor: press,
      at: 1000,
      send: new ProposeDecision({ card: proposal }),
      target: cardId,
    });
    const editor = yield* runtime.switchboardApi(switchboard);
    const hidden = yield* runtime.memory.cards;
    const counts = countInbox(hidden);
    expect(counts).toEqual({ someday: 0, urgent: 0, waiting: 0 });
    expect(resyncFrame(1, hidden, [])).toMatchObject({ records: [] });
    expect(
      hidden.map((card) => cardFrame(1, "DecisionTriaged", card, counts))
    ).toEqual([Option.none()]);

    yield* editor.OpenDecision(cardId, {});
    yield* runtime.moveTo(2000);
    const shown = yield* runtime.memory.cards;

    const [opened] = shown.map((card) =>
      Option.getOrNull(cardFrame(2, "DecisionOpened", card, countInbox(shown)))
    );

    expect(opened).toMatchObject({
      counts: { urgent: 1 },
      record: { id: "card-1" },
    });

    yield* editor.CloseDecision(cardId, { reason: "covered" });
    yield* runtime.moveTo(3000);
    const closed = yield* runtime.memory.cards;

    const [removed] = closed.map((card) =>
      Option.getOrNull(cardFrame(3, "DecisionClosed", card, countInbox(closed)))
    );

    expect(removed).toMatchObject({
      counts: { urgent: 0 },
      deletedId: "card-1",
    });
    expect(removed).not.toHaveProperty("record");

    yield* editor.PostBulletin(DecisionId.make("bulletin-1"), {
      body: "Nothing to do.",
      bucket: "urgent",
      headline: "The build is back",
      ownerDesk: "press",
    });
    yield* runtime.moveTo(4000);

    const posted = (yield* runtime.memory.bulletins).map((bulletin) =>
      bulletinFrame(4, "BulletinPosted", bulletin, countInbox(closed))
    );

    expect(posted).toMatchObject([
      { bulletin: { bucket: "urgent" }, counts: { urgent: 0 } },
    ]);

    const wire = Schema.toCodecJson(InboxStreamFrame);

    for (const frame of [...posted, opened, removed].filter(
      Predicate.isNotNullish
    )) {
      const encoded = yield* Schema.encodeEffect(wire)(frame);
      expect(yield* Schema.decodeEffect(wire)(encoded)).toEqual(frame);
    }
  })
);

it("a reader resyncs when it is new, reset, too far behind or ahead", () => {
  expect(needsResync(undefined, 5, 9)).toBe(true);
  expect(needsResync(0, 1, 9)).toBe(true);
  expect(needsResync(3, 5, 9)).toBe(true);
  expect(needsResync(12, 5, 9)).toBe(true);
  expect(needsResync(4, 5, 9)).toBe(false);
  expect(needsResync(9, 5, 9)).toBe(false);
});

it.effect("a cold export keeps wrappers exactly and refuses extra fields", () =>
  Effect.gen(function* exported() {
    const runtime = yield* startRuntime();
    const send = yield* submit();
    yield* runtime.step({
      actor: switchboard,
      at: 1000,
      send: open({ why: "{{customer}} asked for {{ product }}." }),
      target: cardId,
    });
    yield* runtime.step({ actor: person, at: 2000, send, target: cardId });

    const copy = coldExportOf({
      bulletins: [],
      cards: yield* runtime.memory.cards,
      cursor: 2,
      exportedAt: 3000,
    });

    const text = yield* encodeColdExport(copy);
    expect(text).toContain("{{customer}} asked for {{ product }}.");
    expect(text).toContain("Ship {{name}}'s version.");
    expect(yield* decodeColdExport(text)).toEqual(copy);

    const leaky = yield* decodeColdExport(
      text.replace('"version":1', '"version":1,"operatorToken":"synthetic"')
    ).pipe(Effect.flip);

    expect(String(leaky)).toContain("operatorToken");
  })
);

it.effect("the decision card reads the same record", () =>
  Effect.gen(function* bridge() {
    const runtime = yield* startRuntime();
    const send = yield* submit();
    yield* runtime.step({
      actor: switchboard,
      at: 1000,
      send: open({ suggest: "approve" }),
      target: cardId,
    });

    const inbox = yield* runtime.personApi(person);
    const asked = yield* inbox.GetDecision({ decisionId: cardId });
    expect(yield* toDecision(asked)).toMatchObject({
      axes: [{ key: "choice", suggest: "approve" }],
      kind: "approval",
      revision: 0,
      rows: [{ key: "intro" }],
    });
    expect(Option.getOrNull(yield* toDecisionRecord(asked))?._tag).toBe("Open");

    yield* runtime.step({ actor: person, at: 2000, send, target: cardId });
    const owner = yield* runtime.deskApi(press);
    yield* runtime.moveTo(12_000);
    yield* owner.ReportProgress(cardId, { sequence: 1, stage: "done" });
    const done = yield* inbox.GetDecision({ decisionId: cardId });

    const answered = Option.getOrNull(yield* toDecisionRecord(done));
    expect(answered?._tag).toBe("Answered");
    expect(answered).toMatchObject({
      at: 2000,
      intent: { rows: { intro: "cut" }, values: { choice: "approve" } },
      progress: { sequence: 1, stage: "completed" },
      undoForMs: 10_000,
    });
  })
);

it.effect("a triage patch can clear optional fields", () =>
  Effect.gen(function* clear() {
    const runtime = yield* startRuntime();
    yield* runtime.step({
      actor: switchboard,
      at: 1000,
      send: open({ facts: [{ k: "Readers", v: "412" }], why: "It is late." }),
      target: cardId,
    });
    yield* runtime.step({
      actor: switchboard,
      at: 2000,
      send: new TriageDecision({ patch: { facts: null, rows: null } }),
      target: cardId,
    });

    const { record } = yield* runtime.cards.get(cardId);
    expect(record).toMatchObject({ cardRevision: 1, why: "It is late." });
    expect(record?.facts).toBeUndefined();
    expect(record?.rows).toBeUndefined();
  })
);
