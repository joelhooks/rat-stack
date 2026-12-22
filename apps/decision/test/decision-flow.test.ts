import { expect, it } from "@effect/vitest";
import { decodeColdExport } from "@rat-stack/decision-domain/cold-export";
import { InboxStreamFrame } from "@rat-stack/decision-domain/inbox-stream";
import { DecisionId } from "@rat-stack/decision-domain/values";
import { Effect, Redacted, Schema } from "effect";

import { InboxChange } from "../src/inbox-feed.ts";
import { mintSideChatToken } from "../src/side-chat-token.ts";
import {
  as,
  bearer,
  decodeFrames,
  draft,
  openCard,
  sideChatRef,
  startServer,
  tap,
  tokens,
} from "./harness.ts";

type Server = Effect.Success<ReturnType<typeof startServer>>;

const decodeTicket = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ ticket: Schema.String, expiresAt: Schema.Finite })
  )
);

const upgrade = { upgrade: "websocket" };

const lastChange = Effect.fnUntraced(function* lastChange(server: Server) {
  return yield* Effect.fromNullishOr(
    server.pushed.findLast(InboxStreamFrame.guards.InboxChanged)
  );
});

const openUrgent = Effect.fnUntraced(function* openUrgent(
  server: Server,
  target: string
) {
  yield* server.send("POST", "/switchboard/OpenDecision", {
    headers: as.switchboard,
    body: openCard(target),
  });

  const { record } = yield* lastChange(server);

  return yield* Effect.fromNullishOr(record);
});

it.effect("wakes the owner once, only after the undo window closes", () =>
  Effect.gen(function* answerAndRelease() {
    const server = yield* startServer();
    const record = yield* openUrgent(server, "card-1");
    expect((yield* lastChange(server)).counts.urgent).toBe(1);

    const { input, target } = yield* tap("card-1", record, "tap-1");

    const { guardSeen: _seen, ...unseen } = input;

    const unguarded = yield* server.send("POST", "/person/SubmitDecision", {
      headers: as.person,
      body: { target, input: unseen },
    });

    expect(unguarded.status).toBeGreaterThanOrEqual(400);
    expect((yield* lastChange(server)).counts.urgent).toBe(1);

    const answered = yield* server.send("POST", "/person/SubmitDecision", {
      headers: as.person,
      body: { target, input },
    });

    expect(answered.status).toBe(200);
    const change = yield* lastChange(server);
    expect(change.event).toBe("DecisionAnswered");
    expect(change.counts.urgent).toBe(0);

    yield* server.moveTo(9999);
    yield* server.drain;
    expect(yield* server.sweep()).toBe(0);
    expect(server.wakes).toEqual([]);

    yield* server.moveTo(10_000);
    yield* server.drain;

    expect(server.wakes.map(({ wakeId }) => wakeId)).toEqual(["card-1/tap-1"]);
    expect((yield* lastChange(server)).event).toBe("AnswerReleased");

    yield* server.moveTo(120_000);
    expect(yield* server.sweep()).toBe(0);
    yield* server.drain;
    expect(server.wakes).toHaveLength(1);
  }).pipe(Effect.scoped)
);

it.effect("wakes nobody when the person takes the answer back in time", () =>
  Effect.gen(function* answerAndUndo() {
    const server = yield* startServer();
    const record = yield* openUrgent(server, "card-1");

    yield* server.send("POST", "/person/SubmitDecision", {
      headers: as.person,
      body: yield* tap("card-1", record, "tap-1"),
    });

    yield* server.moveTo(9000);

    const undone = yield* server.send("POST", "/person/UndoDecision", {
      headers: as.person,
      body: { target: "card-1", input: { submissionKey: "tap-1" } },
    });

    expect(undone.status).toBe(200);
    const change = yield* lastChange(server);
    expect(change.event).toBe("DecisionUndone");
    expect(change.counts.urgent).toBe(1);

    yield* server.moveTo(60_000);
    expect(yield* server.sweep()).toBe(0);
    yield* server.drain;
    expect(server.wakes).toEqual([]);
  }).pipe(Effect.scoped)
);

it.effect("the sweep releases an answer whose own alarm never fired", () =>
  Effect.gen(function* sweepAnswer() {
    const server = yield* startServer();
    const record = yield* openUrgent(server, "card-1");

    yield* server.send("POST", "/person/SubmitDecision", {
      headers: as.person,
      body: yield* tap("card-1", record, "tap-1"),
    });

    yield* server.moveTo(9999);
    expect(yield* server.sweep()).toBe(0);
    yield* server.moveTo(10_000);
    expect(yield* server.sweep()).toBe(1);
    yield* server.drain;
    expect(server.wakes).toHaveLength(1);
    expect(yield* server.sweep()).toBe(0);
    expect(server.wakes).toHaveLength(1);
  }).pipe(Effect.scoped)
);

const investigate = Effect.fnUntraced(function* investigate(server: Server) {
  const { status } = yield* server.send(
    "POST",
    "/person/SleepForInvestigation",
    {
      headers: as.person,
      body: { target: "card-1", input: { sideChatRef } },
    }
  );

  expect(status).toBe(200);
  const change = yield* lastChange(server);
  expect(change.event).toBe("InvestigationStarted");
  expect(change.counts.urgent).toBe(0);
});

it.effect("a side chat investigates, reports and puts the card back", () =>
  Effect.gen(function* quickNote() {
    const server = yield* startServer();
    yield* openUrgent(server, "card-1");
    yield* investigate(server);

    const token = yield* mintSideChatToken(
      Redacted.make(tokens.sideChat),
      {
        decisionId: DecisionId.make("card-1"),
        threadId: sideChatRef.threadId,
      },
      60_000
    );

    const reported = yield* server.send("POST", "/side-chat/AnnotateDecision", {
      headers: bearer(Redacted.value(token)),
      body: {
        target: "card-1",
        input: { body: "The list is current.", wake: true },
      },
    });

    expect(reported.status).toBe(200);

    expect(
      server.pushed
        .filter(InboxStreamFrame.guards.InboxChanged)
        .map(({ counts, event }) => [event, counts.urgent])
    ).toEqual([
      ["DecisionOpened", 1],
      ["InvestigationStarted", 0],
      ["DecisionAnnotated", 0],
      ["DecisionWoken", 1],
    ]);

    const { record } = yield* lastChange(server);
    expect(record?.notes.map(({ body }) => body)).toEqual([
      "The list is current.",
    ]);
  }).pipe(Effect.scoped)
);

it.effect("the sweep brings back a card whose side chat never reported", () =>
  Effect.gen(function* sweepInvestigation() {
    const server = yield* startServer();
    yield* openUrgent(server, "card-1");
    yield* investigate(server);

    yield* server.moveTo(3_599_999);
    expect(yield* server.sweep()).toBe(0);
    yield* server.moveTo(3_600_000);
    expect(yield* server.sweep()).toBe(1);
    yield* server.drain;
    const change = yield* lastChange(server);
    expect(change.event).toBe("SnoozeExpired");
    expect(change.counts.urgent).toBe(1);
    expect(server.wakes).toEqual([]);
  }).pipe(Effect.scoped)
);

const mint = Effect.fnUntraced(function* mint(server: Server) {
  const { status, text } = yield* server.send("POST", "/ws-ticket", {
    headers: as.person,
  });

  expect(status).toBe(201);

  return yield* decodeTicket(text);
});

const join = Effect.fnUntraced(function* join(server: Server, ticket: string) {
  const { status } = yield* server.send("GET", `/ws?since=0&ticket=${ticket}`, {
    headers: upgrade,
  });

  return status;
});

it.effect("a socket ticket works once and dies after fifteen seconds", () =>
  Effect.gen(function* useTickets() {
    const server = yield* startServer();
    const first = yield* mint(server);
    expect(first.expiresAt).toBe(15_000);
    expect(first.ticket.length).toBeGreaterThanOrEqual(43);
    expect(yield* join(server, first.ticket)).toBe(200);
    expect(yield* join(server, first.ticket)).toBe(401);

    const second = yield* mint(server);
    const third = yield* mint(server);
    expect(second.ticket).not.toBe(third.ticket);
    yield* server.moveTo(14_999);
    expect(yield* join(server, second.ticket)).toBe(200);
    yield* server.moveTo(15_000);
    expect(yield* join(server, third.ticket)).toBe(401);

    const other = yield* mint(server);

    const elsewhere = yield* server.send(
      "GET",
      `/export?ticket=${other.ticket}`
    );

    expect(elsewhere.status).toBe(401);
  }).pipe(Effect.scoped)
);

it.effect("a bearer token joins the socket without a ticket", () =>
  Effect.gen(function* serverToServer() {
    const server = yield* startServer();

    for (const [headers, expected] of [
      [as.person, 200],
      [as.switchboard, 200],
      [as.press, 403],
    ] as const) {
      const { status } = yield* server.send("GET", "/ws?since=0", {
        headers: { ...headers, ...upgrade },
      });

      expect(status).toBe(expected);
    }
  }).pipe(Effect.scoped)
);

it.effect("sends a snapshot only when a cursor can't be continued", () =>
  Effect.gen(function* resync() {
    const server = yield* startServer({ limits: { retainedFrames: 3 } });

    for (const id of ["card-1", "card-2", "card-3", "card-4", "card-5"]) {
      yield* openUrgent(server, id);
    }

    const read = Effect.fnUntraced(function* read(
      query: string,
      headers: Record<string, string> = {}
    ) {
      const { text } = yield* server.send("GET", `/stream${query}`, {
        headers: { ...as.person, ...headers },
      });

      return (yield* decodeFrames(text)).map(({ _tag, cursor }) => [
        _tag,
        cursor,
      ]);
    });

    const snapshot = [["SnapshotResync", 5]];

    for (const query of ["", "?since=0", "?since=1", "?since=6", "?since=x"]) {
      expect(yield* read(query), query).toEqual(snapshot);
    }

    const tail = [
      ["InboxChanged", 3],
      ["InboxChanged", 4],
      ["InboxChanged", 5],
    ];

    expect(yield* read("?since=2")).toEqual(tail);
    expect(yield* read("?since=0", { "last-event-id": "2" })).toEqual(tail);
    expect(yield* read("?since=5")).toEqual([]);
  }).pipe(Effect.scoped)
);

it.effect("a snapshot drops answers after a week but the list keeps them", () =>
  Effect.gen(function* oldAnswers() {
    const server = yield* startServer();
    const record = yield* openUrgent(server, "card-1");

    yield* server.send("POST", "/person/SubmitDecision", {
      headers: as.person,
      body: yield* tap("card-1", record, "tap-1"),
    });

    yield* server.moveTo(10_000);
    yield* server.drain;

    const snapshotAt = Effect.fnUntraced(function* snapshotAt(
      at: number,
      id: string
    ) {
      yield* server.moveTo(at);
      yield* openUrgent(server, id);

      const { text } = yield* server.send("GET", "/stream?since=0", {
        headers: as.person,
      });

      return (yield* decodeFrames(text)).flatMap((frame) =>
        "records" in frame ? frame.records.map((card) => card.id) : []
      );
    });

    const week = 604_800_000;

    expect(yield* snapshotAt(10_000 + week, "card-2")).toEqual([
      "card-1",
      "card-2",
    ]);

    expect(yield* snapshotAt(10_001 + week, "card-3")).toEqual([
      "card-2",
      "card-3",
    ]);

    const answered = yield* server.index.inbox({ view: "answered" }, null, {
      take: 10,
      after: undefined,
    });

    expect(answered.entries.map(({ id }) => id)).toEqual(["card-1"]);
  }).pipe(Effect.scoped)
);

it.effect("exports every card as written, with no credential in it", () =>
  Effect.gen(function* exportInbox() {
    const server = yield* startServer();
    yield* openUrgent(server, "card-1");
    const { ownerDesk: _desk, sideChatRef: _chat, ...proposal } = draft;

    yield* server.send("POST", "/desk/ProposeDecision", {
      headers: as.press,
      body: { target: "card-2", input: { card: proposal } },
    });

    yield* server.send("POST", "/switchboard/PostBulletin", {
      headers: as.switchboard,
      body: {
        target: "bulletin-1",
        input: {
          bucket: "urgent",
          headline: "Synthetic notice",
          body: "Hello {{name}}.",
          ownerDesk: "press",
        },
      },
    });

    for (const headers of [as.person, as.switchboard]) {
      const {
        headers: sent,
        status,
        text,
      } = yield* server.send("GET", "/export", { headers });

      expect(status).toBe(200);
      expect(sent.get("cache-control")).toBe("private, no-store");
      const copy = yield* decodeColdExport(text);
      expect(copy.cards.map(({ id }) => id)).toEqual(["card-1", "card-2"]);
      expect(copy.cards[0]?.title).toBe("Send the {{campaign}} digest");
      expect(copy.bulletins[0]?.body).toBe("Hello {{name}}.");
      expect(copy.counts.urgent).toBe(1);
      expect(copy.cursor).toBe(2);

      for (const secret of Object.values(tokens)) {
        expect(text).not.toContain(secret);
      }
    }
  }).pipe(Effect.scoped)
);

it.effect("a repeated index event changes nothing on the stream", () =>
  Effect.gen(function* repeatedDelivery() {
    const server = yield* startServer();
    const record = yield* openUrgent(server, "card-1");

    const publish = (...seqs: readonly number[]) =>
      server.ledger.publish(
        seqs.map((seq) =>
          InboxChange.cases.Card.make({
            stream: "DecisionCard/repeat",
            seq,
            event: "DecisionOpened",
            record,
          })
        )
      );

    expect(yield* publish(1, 1)).toHaveLength(1);
    expect(yield* publish(1)).toEqual([]);
    expect(yield* publish(2)).toHaveLength(1);
  }).pipe(Effect.scoped)
);
