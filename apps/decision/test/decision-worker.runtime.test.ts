import { expect } from "@effect/vitest";
import { decodeColdExport } from "@rat-stack/decision-domain/cold-export";
import { PersonApi } from "@rat-stack/decision-domain/person-api.api";
import { DecisionId } from "@rat-stack/decision-domain/values";
import { Effect, Predicate, Redacted } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import DecisionWorker from "../src/decision-worker.ts";
import { mintSideChatToken } from "../src/side-chat-token.ts";
import {
  bootDecisions,
  configured,
  decodeTicket,
  nameOf,
  openSocket,
  recordOf,
  workerd,
} from "./boot.ts";
import {
  as,
  bearer,
  draft,
  openCard,
  sideChatRef,
  tap,
  tokens,
} from "./harness.ts";
import type { CallBody } from "./harness.ts";
import { expectedSignature, openWakeReceiver } from "./wake-receiver.ts";

const markupSinks =
  /innerHTML|outerHTML|insertAdjacentHTML|document\.write|new Function|style="/u;

workerd("live").provider(
  "a card travels from Switchboard to the person and back through real sockets, D1 and alarms",
  (stack) =>
    Effect.gen(function* liveWorker() {
      const receiver = yield* openWakeReceiver((received) =>
        received === 1 ? 204 : 500
      );

      const { events, root, send, sockets } = yield* bootDecisions(
        // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider errors; this local runtime boundary closes them with orDie.
        stack.deploy(DecisionWorker).pipe(
          Effect.orDie,
          configured({
            DECISION_PERSON_ACTION_TOKEN: tokens.personAction,
            DECISION_SWITCHBOARD_TOKEN: tokens.switchboard,
            DECISION_SIDE_CHAT_SECRET: tokens.sideChat,
            DECISION_DESK_TOKENS: `press:${tokens.press},studio:${tokens.studio}`,
            DECISION_WAKE_HMAC_SECRET: tokens.wake,
            DECISION_WAKE_WEBHOOK_URL: receiver.url,
          })
        )
      );

      for (const path of ["/export", "/stream", "/ws", "/person/GetCounts"]) {
        expect((yield* send(path)).status, path).toBe(401);
      }

      expect((yield* send("/export", as.press)).status).toBe(403);

      for (const [path, content] of [
        ["/", '<div id="desk"></div>'],
        ["/app.js", "/ws-ticket"],
        ["/app.css", "#181825"],
      ] as const) {
        expect((yield* send(path)).status, path).toBe(401);
        expect((yield* send(path, as.switchboard)).status, path).toBe(403);
        expect((yield* send(path, as.press)).status, path).toBe(403);
        const served = yield* send(path, as.person);
        expect(served.status, path).toBe(200);
        expect(served.text.includes(content), path).toBe(true);
        expect(markupSinks.exec(served.text)?.[0], path).toBeUndefined();
      }

      expect(
        (yield* send("/person/UndoDecision", as.switchboard, {})).status
      ).toBe(403);

      const stranger = yield* openSocket(`${sockets}/ws?since=0`);
      expect(yield* stranger.first).toBe("refused");

      const { ticket } = yield* decodeTicket(
        (yield* send("/ws-ticket", as.person, {})).text
      );

      const browser = yield* openSocket(
        `${sockets}/ws?since=0&ticket=${ticket}`
      );

      expect(nameOf(yield* browser.next)).toEqual(["SnapshotResync", 0, 0]);

      const reused = yield* openSocket(`${sockets}/ws?ticket=${ticket}`);
      expect(yield* reused.first).toBe("refused");

      const adapter = yield* openSocket(`${sockets}/ws?since=0`, as.person);
      expect(nameOf(yield* adapter.next)).toEqual(["SnapshotResync", 0, 0]);

      const both = Effect.fnUntraced(function* both() {
        const frame = yield* browser.next;
        expect(yield* adapter.next).toEqual(frame);

        return frame;
      });

      const act = Effect.fnUntraced(function* act(
        path: string,
        headers: Record<string, string>,
        body: CallBody
      ) {
        const { status, text } = yield* send(path, headers, body);
        expect(status, text).toBe(200);
        const frame = yield* both();

        return { frame, name: nameOf(frame) };
      });

      const undone = yield* act(
        "/switchboard/OpenDecision",
        as.switchboard,
        openCard("card-1", { undoForMs: 2000 })
      );

      expect(undone.name).toEqual(["DecisionOpened", 1, 1]);

      expect(
        (yield* act(
          "/person/SubmitDecision",
          as.person,
          yield* tap("card-1", yield* recordOf(undone.frame), "tap-1")
        )).name
      ).toEqual(["DecisionAnswered", 2, 0]);

      expect(
        (yield* act("/person/UndoDecision", as.person, {
          target: "card-1",
          input: { submissionKey: "tap-1" },
        })).name
      ).toEqual(["DecisionUndone", 3, 1]);

      const opened = yield* act(
        "/switchboard/OpenDecision",
        as.switchboard,
        openCard("card-2", { undoForMs: 2500 })
      );

      expect(opened.name).toEqual(["DecisionOpened", 4, 2]);

      expect(
        (yield* act(
          "/person/SubmitDecision",
          as.person,
          yield* tap("card-2", yield* recordOf(opened.frame), "tap-2")
        )).name
      ).toEqual(["DecisionAnswered", 5, 1]);

      expect(receiver.received).toEqual([]);
      expect(nameOf(yield* both())).toEqual(["AnswerReleased", 6, 1]);
      const post = yield* receiver.nextWake;
      expect(post.headers["decision-wake-id"]).toBe("card-2/tap-2");
      expect(post.headers["decision-signature"]).toBe(expectedSignature(post));

      expect(
        (yield* act("/person/SleepForInvestigation", as.person, {
          target: "card-1",
          input: { sideChatRef },
        })).name
      ).toEqual(["InvestigationStarted", 7, 0]);

      const chat = yield* mintSideChatToken(
        Redacted.make(tokens.sideChat),
        {
          decisionId: DecisionId.make("card-1"),
          threadId: sideChatRef.threadId,
        },
        60_000
      );

      const report = {
        input: { body: "Checked {{name}}.", wake: true },
      };

      expect(
        (yield* send(
          "/side-chat/AnnotateDecision",
          bearer(Redacted.value(chat)),
          {
            ...report,
            target: "card-2",
          }
        )).status
      ).toBe(403);

      expect(
        (yield* act(
          "/side-chat/AnnotateDecision",
          bearer(Redacted.value(chat)),
          {
            ...report,
            target: "card-1",
          }
        )).name
      ).toEqual(["DecisionAnnotated", 8, 0]);

      expect(nameOf(yield* both())).toEqual(["DecisionWoken", 9, 1]);

      expect(yield* events({}, 1)).toEqual([["SnapshotResync", 9, 1]]);

      expect(yield* events({ "last-event-id": "7" }, 2)).toEqual([
        ["DecisionAnnotated", 8, 0],
        ["DecisionWoken", 9, 1],
      ]);

      const cron = yield* send(
        `/cdn-cgi/handler/scheduled?cron=${encodeURIComponent("* * * * *")}`
      );

      expect(cron.status).toBe(200);

      const http = yield* HttpClient.HttpClient;

      const rpcAs = (headers: Record<string, string>) =>
        PersonApi.clientHttp(`${root}/person`).pipe(
          Effect.provideService(
            HttpClient.HttpClient,
            http.pipe(
              HttpClient.mapRequest(HttpClientRequest.setHeaders(headers))
            )
          )
        );

      const person = yield* rpcAs(as.person);

      expect(yield* person.GetCounts({})).toEqual({
        urgent: 1,
        waiting: 0,
        someday: 0,
      });

      const stray = yield* rpcAs({});

      const refused = yield* stray
        .GetCounts({}, { headers: as.person })
        .pipe(Effect.flip);

      expect(Predicate.isTagged(refused, "RpcClientError")).toBe(true);

      const copy = yield* decodeColdExport(
        (yield* send("/export", as.switchboard)).text
      );

      expect(copy.cursor).toBe(9);
      expect(copy.cards.map(({ id }) => id)).toEqual(["card-1", "card-2"]);
      expect(copy.cards[0]?.title).toBe(draft.title);
      expect(copy.cards[0]?.notes[0]?.body).toBe("Checked {{name}}.");
      expect(receiver.received).toHaveLength(1);
    }).pipe(Effect.scoped)
);
