import { expect, it } from "@effect/vitest";
import { InboxStreamFrame } from "@rat-stack/decision-domain/inbox-stream";
import { NoteAuthor } from "@rat-stack/decision-domain/values";
import { Effect } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { WebDesk } from "../src/client/web-desk/component.ts";
import { Outcome, PersonAction } from "../src/client/web-desk/desk-server.ts";
import type { OutcomeValue } from "../src/client/web-desk/desk-server.ts";
import type { Frame } from "../src/client/web-desk/inbox.ts";
import { DeskMessage } from "../src/client/web-desk/message.ts";
import { SendAction } from "../src/client/web-desk/send-action.ts";
import {
  answeredCard,
  bulletin,
  counts,
  makeCard,
  snapshot,
} from "./web-desk-fixture.ts";

const button = (name: string) => HtmlLocator.role("button", { name });

const radio = (name: string) => HtmlLocator.role("radio", { name });

const alert = HtmlLocator.role("alert");

const showDesk = Effect.fnUntraced(function* showDesk(
  frame: Frame,
  at: number
) {
  const scene = yield* HtmlScene.make(WebDesk, {
    session: "session",
    timeZone: "UTC",
  });

  scene.subscription("inbox", DeskMessage.ReceivedFrame({ frame, at }));

  return scene;
});

const hostile = (field: string) =>
  `<img src=x onerror="alert('${field}')"> {{${field}}}`;

const settled = (outcome: OutcomeValue) =>
  DeskMessage.SettledAction({
    id: "card-1",
    action: "submit",
    outcome,
    at: 5000,
  });

it.effect("shows hostile card text as text", () =>
  Effect.gen(function* hostileText() {
    const card = yield* makeCard("card-1", {
      title: hostile("title"),
      statusSummary: hostile("summary"),
      facts: [{ k: hostile("key"), v: hostile("value") }],
      why: hostile("why"),
      personNotes: [
        {
          at: 2,
          body: hostile("person note"),
          cardRevision: 0,
          receiptId: "phone",
          noteId: "1".repeat(64),
        },
      ],
      notes: [
        {
          at: 1,
          author: NoteAuthor.cases.Switchboard.make({}),
          body: hostile("note"),
        },
      ],
      guard: { class: "send", specifics: hostile("guard") },
    });

    const news = bulletin("news-1", {
      headline: hostile("headline"),
      body: hostile("body"),
    });

    const scene = yield* showDesk(snapshot(1, [card], [news]), 0);

    for (const field of [
      "title",
      "summary",
      "key",
      "value",
      "why",
      "note",
      "person note",
      "guard",
    ]) {
      scene.expect(Locator.text(hostile(field))).toExist();
    }

    scene.expect(Locator.tag("img")).toBeAbsent();
    scene.click(button("News"));
    scene.expect(Locator.text(hostile("headline"))).toExist();
    scene.expect(Locator.text(hostile("body"))).toExist();
    scene.expect(Locator.tag("img")).toBeAbsent();
  })
);

it.effect("sends one key for a retry and a new key for a new answer", () =>
  Effect.gen(function* retryKeys() {
    const scene = yield* showDesk(snapshot(1, [yield* makeCard("card-1")]), 0);

    const confirm = () => {
      scene.click(button("Confirm"));
      const [sent] = scene.pending;
      const { args } = sent?.command ?? {};

      return args;
    };

    const lost = settled(Outcome.cases.Unconfirmed.make({}));
    scene.click(radio("Approve"));
    const first = confirm();
    scene.resolve(SendAction, lost);
    scene.expect(alert).toHaveText(/won't count twice/u);
    const retry = confirm();
    scene.resolve(SendAction, lost);
    scene.click(radio("Decline"));
    const changed = confirm();
    scene.resolve(SendAction, lost);

    expect(first).toMatchObject({
      action: {
        provenance: { surface: "web-desk" },
        values: { choice: "approve" },
      },
    });

    expect(retry).toEqual(first);
    expect(changed).toMatchObject({
      action: { values: { choice: "decline" } },
    });
    const keyOf = /web-desk\.session\.\d+/u;

    expect(keyOf.exec(JSON.stringify(changed))?.[0]).not.toBe(
      keyOf.exec(JSON.stringify(first))?.[0]
    );
  })
);

it.effect("shows the latest card when an answer is refused", () =>
  Effect.gen(function* refusedAnswer() {
    const card = yield* makeCard("card-1");
    const scene = yield* showDesk(snapshot(1, [card]), 0);

    const refuse = (outcome: OutcomeValue) => {
      scene.click(radio("Approve")).click(button("Confirm"));
      scene.resolve(SendAction, settled(outcome));
    };

    const rewritten = yield* makeCard("card-1", {
      title: "Send the longer digest",
    });

    refuse(
      Outcome.cases.Refused.make({
        reason: "ChoicesChanged",
        record: rewritten,
      })
    );

    scene
      .expect(HtmlLocator.role("heading", { name: rewritten.title }))
      .toExist();

    scene.expect(alert).toHaveText(/nothing was sent/u);
    scene.expect(radio("Approve")).toBeChecked(false);
    scene.expect(button("Confirm")).toBeDisabled();

    refuse(
      Outcome.cases.Refused.make({
        reason: "AlreadyClosed",
        record: yield* answeredCard("card-1", 3000),
      })
    );

    scene.expect(alert).toHaveText(/already answered/u);
    scene.expect(button("Confirm")).toBeAbsent();
    scene
      .click(button("Waiting"))
      .click(HtmlLocator.role("button", { name: /^Urgent/u }));
    scene.expect(Locator.text("Nothing urgent.")).toExist();
  })
);

it.effect("counts Urgent only and clears news in one tap", () =>
  Effect.gen(function* tabs() {
    const news = bulletin("news-1");

    const cards = [
      yield* makeCard("card-1"),
      yield* makeCard("card-2", { bucket: "waiting" }),
    ];

    const scene = yield* showDesk(snapshot(1, cards, [news]), 0);
    scene.expect(Locator.attr("class", "count")).toHaveText("1");
    scene.click(button("News")).click(button("Got it"));

    scene.expectExact(
      SendAction.make({
        id: "news-1",
        action: PersonAction.cases.AckBulletin.make({}),
      })
    );

    scene.resolve(
      SendAction,
      DeskMessage.SettledAction({
        id: "news-1",
        action: "acknowledge",
        outcome: Outcome.cases.BulletinSaved.make({}),
        at: 5,
      })
    );

    scene.expect(Locator.text("No unread news.")).toExist();
  })
);

it.effect(
  "takes Undo away when the clock runs out or the answer is released",
  () =>
    Effect.gen(function* undoEnds() {
      const card = yield* answeredCard("card-1", 12_000);
      const scene = yield* showDesk(snapshot(1, [card]), 4500);
      scene.click(button("Answered"));
      scene.expect(button("Undo (8s)")).toExist();
      scene.subscription("clock", DeskMessage.Ticked({ at: 11_001 }));
      scene.expect(button("Undo (1s)")).toExist();

      scene.subscription(
        "inbox",
        DeskMessage.ReceivedFrame({
          frame: InboxStreamFrame.cases.InboxChanged.make({
            cursor: 2,
            event: "AnswerReleased",
            record: { ...card, releasedAt: 11_002 },
            counts,
          }),
          at: 11_002,
        })
      );

      scene.expect(HtmlLocator.role("button", { name: /^Undo/u })).toBeAbsent();

      const late = yield* showDesk(snapshot(1, [card]), 11_999);
      late.click(button("Answered"));
      late.subscription("clock", DeskMessage.Ticked({ at: 12_000 }));
      late.expect(HtmlLocator.role("button", { name: /^Undo/u })).toBeAbsent();
    })
);
