import { expect, it } from "@effect/vitest";
import { InboxStreamFrame } from "@rat-stack/decision-domain/inbox-stream";
import { Effect, Layer, Queue, Schema, Stream } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";

import { WebDesk } from "../src/client/web-desk/component.ts";
import {
  DeskServer,
  Outcome,
  PersonAction,
} from "../src/client/web-desk/desk-server.ts";
import type { DeskServerService } from "../src/client/web-desk/desk-server.ts";
import { HashGuard } from "../src/client/web-desk/hash-guard.ts";
import { inboxMessages } from "../src/client/web-desk/inbox-sync.ts";
import { LinkLost } from "../src/client/web-desk/link-lost.ts";
import { LinkEvent, LiveLink } from "../src/client/web-desk/live-link.ts";
import { DeskMessage } from "../src/client/web-desk/message.ts";
import { SendAction } from "../src/client/web-desk/send-action.ts";
import { SignInNeeded } from "../src/client/web-desk/sign-in-needed.ts";
import { as, decodeFrames, openCard, startServer } from "./harness.ts";
import { counts, makeCard, snapshot } from "./web-desk-fixture.ts";

type Server = Effect.Success<ReturnType<typeof startServer>>;

const origin = "https://decision.example.test";

const decodeBody = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      target: Schema.optionalKey(Schema.String),
      input: Schema.optionalKey(Schema.Unknown),
    })
  )
);

const bodyOf = Effect.fnUntraced(function* bodyOf(
  request: HttpClientRequest.HttpClientRequest
) {
  const web = yield* HttpClientRequest.toWeb(request);

  return yield* decodeBody(yield* Effect.promise(() => web.text()));
}, Effect.orDie);

const browserTo = (server: Server, headers: Record<string, string>) =>
  DeskServer.layer.pipe(
    Layer.provide(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make(
          Effect.fnUntraced(function* fromServer(request, url) {
            const answer = yield* server.send(request.method, url.pathname, {
              headers: { ...headers, origin },
              body: yield* bodyOf(request),
            });

            return HttpClientResponse.fromWeb(
              request,
              new Response(answer.text, { status: answer.status })
            );
          }, Effect.orDie)
        ).pipe(HttpClient.mapRequest(HttpClientRequest.prependUrl(origin)))
      )
    )
  );

const guard = {
  class: "send",
  specifics: "Send {{campaign}} to 12 <b>synthetic</b> readers.\nAt noon.",
};

const confirm = HtmlLocator.role("button", { name: "Confirm" });

const decodeHash = Schema.decodeUnknownEffect(
  Schema.Struct({
    id: Schema.String,
    contentDigest: Schema.String,
    specifics: Schema.String,
  })
);

const decodeSend = Schema.decodeUnknownEffect(
  Schema.Struct({ id: Schema.String, action: Schema.toType(PersonAction) })
);

const personFlow = Effect.fnUntraced(
  function* personFlow(server: Server) {
    yield* server.send("POST", "/switchboard/OpenDecision", {
      headers: as.switchboard,
      body: openCard("card-1", { guard, title: "Synthetic question" }),
    });

    const live = (since: number) =>
      server
        .send("GET", `/stream?since=${String(since)}`, { headers: as.person })
        .pipe(Effect.flatMap(({ text }) => decodeFrames(text)));

    const scene = yield* HtmlScene.make(WebDesk, {
      session: "session",
      timeZone: "America/Los_Angeles",
    });

    const [first] = yield* live(0);
    const frame = yield* Effect.fromNullishOr(first);
    scene.subscription("inbox", DeskMessage.ReceivedFrame({ frame, at: 0 }));

    const issued = Effect.suspend(() =>
      Effect.fromNullishOr(scene.pending[0])
    ).pipe(Effect.map(({ command }) => command.args));

    const answerCard = Effect.fnUntraced(function* answerCard() {
      scene.click(HtmlLocator.role("radio", { name: "Approve" }));
      scene.expect(confirm).toBeDisabled();

      scene.click(
        HtmlLocator.role("checkbox", { name: "I read the exact text above" })
      );

      scene.expect(confirm).toBeDisabled();
      const hash = yield* decodeHash(yield* issued);
      expect(hash.specifics).toBe(guard.specifics);
      scene.resolve(HashGuard, yield* HashGuard.make(hash).effect);
      scene.expect(confirm).toBeDisabled(false).click(confirm);
    });

    const settle = Effect.fnUntraced(function* settle() {
      const sent = yield* decodeSend(yield* issued);
      const settled = yield* SendAction.make(sent).effect;
      scene.resolve(SendAction, settled);

      return settled.outcome;
    });

    const isSaved = Outcome.guards.CardSaved;

    yield* answerCard();
    expect(isSaved(yield* settle())).toBe(true);
    scene.expect(confirm).toBeAbsent();
    scene.expect(HtmlLocator.role("status")).toHaveText(/Approve/u);

    scene.click(HtmlLocator.role("button", { name: "Undo (10s)" }));
    expect(isSaved(yield* settle())).toBe(true);
    scene
      .expect(HtmlLocator.role("radio", { name: "Approve" }))
      .toBeChecked(false);

    yield* answerCard();
    expect(isSaved(yield* settle())).toBe(true);

    expect(
      server.pushed.map((sent) => ("event" in sent ? sent.event : ""))
    ).toEqual([
      "DecisionOpened",
      "DecisionAnswered",
      "DecisionUndone",
      "DecisionAnswered",
    ]);
  },
  (flow, server) =>
    flow.pipe(
      Effect.provide(
        Layer.merge(SendAction.layer, HashGuard.layer).pipe(
          Layer.provide(browserTo(server, as.person))
        )
      )
    )
);

it.effect("answers, undoes and answers again through the real routes", () =>
  startServer().pipe(Effect.flatMap(personFlow), Effect.scoped)
);

it.effect("tells a refusal, a lost sign-in and a lost reply apart", () =>
  Effect.gen(function* outcomes() {
    const server = yield* startServer();

    yield* server.send("POST", "/switchboard/OpenDecision", {
      headers: as.switchboard,
      body: openCard("card-1"),
    });

    const retier = PersonAction.cases.RetierDecision.make({
      bucket: "someday",
    });

    const act = (
      target: string,
      action: typeof PersonAction.Type,
      headers: Record<string, string>
    ) =>
      DeskServer.pipe(
        Effect.flatMap((desk) => desk.act(target, action)),
        Effect.provide(browserTo(server, headers))
      );

    const saved = yield* act("card-1", retier, as.person);
    expect(Outcome.guards.CardSaved(saved)).toBe(true);

    expect(saved).toMatchObject({
      record: { bucket: "someday", personBucketPin: true },
    });

    expect(yield* act("card-none", retier, as.person)).toEqual(
      Outcome.cases.Refused.make({ reason: "NotFound", record: null })
    );

    expect(
      yield* act(
        "card-1",
        PersonAction.cases.UndoDecision.make({ submissionKey: "never-sent" }),
        as.person
      )
    ).toMatchObject({
      reason: "SubmissionConflict",
      record: { id: "card-1", bucket: "someday" },
    });

    expect(yield* act("card-1", retier, {})).toEqual(
      Outcome.cases.SignedOut.make({})
    );

    const offline = DeskServer.layer.pipe(
      Layer.provide(
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response("down", { status: 503 })
              )
            )
          ).pipe(HttpClient.mapRequest(HttpClientRequest.prependUrl(origin)))
        )
      )
    );

    expect(
      yield* DeskServer.pipe(
        Effect.flatMap((desk) => desk.act("card-1", retier)),
        Effect.provide(offline)
      )
    ).toEqual(Outcome.cases.Unconfirmed.make({}));
  }).pipe(Effect.scoped)
);

const encodeFrame = Schema.encodeEffect(
  Schema.fromJsonString(InboxStreamFrame)
);

const opened = LinkEvent.cases.Opened.make({});

const received = (text: string) => LinkEvent.cases.Received.make({ text });

interface Dial {
  readonly over: "events" | "socket";
  readonly since: number;
  readonly link: Queue.Queue<typeof LinkEvent.Type, LinkLost>;
}

const startSync = Effect.fnUntraced(function* startSync(
  ticket: DeskServerService["ticket"] = Effect.succeed("ticket")
) {
  const dials = yield* Queue.unbounded<Dial>();
  const messages = yield* Queue.unbounded<typeof DeskMessage.Type>();
  const returns = yield* Queue.unbounded<null>();

  const dial = (over: Dial["over"], since: number) =>
    Stream.unwrap(
      Effect.gen(function* dialed() {
        const link = yield* Queue.unbounded<typeof LinkEvent.Type, LinkLost>();
        yield* Queue.offer(dials, { over, since, link });

        return Stream.fromQueue(link);
      })
    );

  yield* inboxMessages.pipe(
    Stream.runForEach((message) => Queue.offer(messages, message)),
    Effect.provideService(LiveLink, {
      socket: (_ticket, since) => dial("socket", since),
      events: (since) => dial("events", since),
      returned: Stream.fromQueue(returns),
    }),
    Effect.provideService(DeskServer, {
      act: () => Effect.succeed(Outcome.cases.Unconfirmed.make({})),
      ticket,
    }),
    Effect.forkScoped
  );

  return { dials, messages, returns };
});

const lose = ({ link }: Dial) => Queue.fail(link, new LinkLost({}));

const change = (cursor: number) =>
  InboxStreamFrame.cases.InboxChanged.make({
    cursor,
    event: "DecisionAnnotated",
    counts,
  });

it.effect("resumes from the last frame it applied after a gap or a drop", () =>
  Effect.gen(function* resume() {
    const { dials, messages } = yield* startSync();
    const first = yield* Queue.take(dials);
    expect([first.over, first.since]).toEqual(["socket", 0]);

    yield* Queue.offerAll(first.link, [
      opened,
      received(yield* encodeFrame(snapshot(4, [yield* makeCard("card-1")]))),
      received("pong"),
      received(yield* encodeFrame(change(5))),
      received(yield* encodeFrame(change(5))),
      received(yield* encodeFrame(change(8))),
    ]);

    expect(
      (yield* Queue.takeN(messages, 4)).map((message) =>
        DeskMessage.guards.ReceivedFrame(message)
          ? message.frame.cursor
          : message._tag
      )
    ).toEqual(["OpenedLink", 4, 5, "LostLink"]);

    yield* TestClock.adjust("1 second");
    const second = yield* Queue.take(dials);
    expect([second.over, second.since]).toEqual(["socket", 5]);

    yield* Queue.offerAll(second.link, [opened, received("{not a frame")]);
    yield* Queue.takeN(messages, 2);
    yield* TestClock.adjust("1 second");
    expect((yield* Queue.take(dials)).since).toBe(0);
  }).pipe(Effect.scoped)
);

it.effect("falls back to the event stream when the socket never opens", () =>
  Effect.gen(function* fallback() {
    const { dials, messages, returns } = yield* startSync();
    yield* lose(yield* Queue.take(dials));

    const events = yield* Queue.take(dials);
    expect([events.over, events.since]).toEqual(["events", 0]);

    yield* Queue.offerAll(events.link, [
      opened,
      received(yield* encodeFrame(snapshot(3, []))),
    ]);

    yield* Queue.takeN(messages, 2);
    yield* Queue.offer(returns, null);
    yield* TestClock.adjust("1 second");
    const back = yield* Queue.take(dials);
    expect([back.over, back.since]).toEqual(["socket", 3]);
  }).pipe(Effect.scoped)
);

it.effect("redials a socket that has gone silent", () =>
  Effect.gen(function* silence() {
    const { dials, messages } = yield* startSync();
    yield* Queue.offer((yield* Queue.take(dials)).link, opened);
    yield* Queue.take(messages);
    yield* TestClock.adjust("50 seconds");
    expect(yield* Queue.take(messages)).toEqual(DeskMessage.LostLink());
    yield* TestClock.adjust("1 second");
    expect((yield* Queue.take(dials)).over).toBe("socket");
  }).pipe(Effect.scoped)
);

it.effect("asks for sign-in and waits for the person to come back", () =>
  Effect.gen(function* signedOut() {
    const { dials, messages } = yield* startSync(
      Effect.fail(new SignInNeeded({}))
    );

    expect(yield* Queue.take(messages)).toEqual(DeskMessage.LostSignIn());
    yield* TestClock.adjust("10 minutes");
    expect(yield* Queue.size(messages)).toBe(0);
    expect(yield* Queue.size(dials)).toBe(0);
  }).pipe(Effect.scoped)
);
