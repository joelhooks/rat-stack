import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { Component } from "effect/ui";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import {
  DecisionDeliveryFailed,
  DecisionIntent,
  DecisionRecord,
  DecisionRefused,
  SubmitReceipt,
} from "../src/index.js";
import type { DecisionProgress } from "../src/index.js";
import { DecisionActor } from "../src/machine.js";
import type { DecisionEvent } from "../src/machine.js";
import { makeMemoryDecisionHost } from "../src/testing.js";
import { DecisionCard, SendDecisionEvent } from "../src/ui/index.js";
import {
  admitted,
  answer,
  answered,
  decision,
  edit,
  later,
  observed,
  policy,
  replaySafePolicy,
  submit,
  surveyDecision,
} from "./fixture.js";
import { openScriptedHost } from "./scripted-host.js";

const button = (name: string) => HtmlLocator.role("button", { name });

const status = HtmlLocator.role("status");

const alert = HtmlLocator.role("alert");

const heading = HtmlLocator.role("heading");

const options = Locator.attr("data-decision-intent", "answer");

const sends = (event: typeof DecisionEvent.Type) =>
  SendDecisionEvent.make({ event });

const delivered = [SendDecisionEvent, Component.noop] as const;

type Host = Effect.Success<ReturnType<typeof openScriptedHost>>;

const render = Effect.fnUntraced(function* render(host: Host) {
  const scene = yield* HtmlScene.make(DecisionCard, {
    timeZone: "America/Los_Angeles",
    view: host.view(),
  });

  const attributes = Locator.elements(scene.root).flatMap(({ attrs }) =>
    Object.entries(attrs ?? {}).map(([name, value]) => `${name}=${value}`)
  );

  expect(attributes).not.toEqual([]);
  expect(Locator.textOf(scene.root)).not.toMatch(/selected/iu);
  expect(attributes.join("\n")).not.toMatch(
    /data-[\w-]*state|green|content:/iu
  );

  return scene;
});

const drafted = SubmitReceipt.cases.Drafted.make({});

const openHost = openScriptedHost({ decision, policy });

const unknown = new DecisionDeliveryFailed({
  effect: "unknown",
  reason: "timeout",
  retryable: true,
});

const offline = new DecisionDeliveryFailed({
  effect: "not-applied",
  reason: "offline",
  retryable: true,
});

it.effect("an open question shows its options and names the suggestion", () =>
  Effect.gen(function* idle() {
    const scene = yield* render(yield* openHost);

    scene.expect(heading).toHaveText(decision.title);
    scene.expect(options).toHaveCount(2);
    scene
      .click(button("Approve · Recommended"))
      .expectExact(sends(submit(answer("approve"))))
      .resolve(...delivered);
    scene
      .click(button("Edit"))
      .expectExact(sends(submit(edit)))
      .resolve(...delivered);
    scene
      .click(button("Later"))
      .expectExact(sends(submit(later)))
      .resolve(...delivered);
  })
);

it.effect("sending disables every option and marks the chosen one", () =>
  Effect.gen(function* submitting() {
    const host = yield* openHost;
    yield* host.send(submit(answer("approve")));
    const scene = yield* render(host);

    scene.expect(button("Approve · Sending…")).toBeDisabled();
    scene.expect(button("Decline")).toBeDisabled();
    scene.expect(status).toHaveText("Sending…");
    scene.expect(button("Edit")).toBeAbsent();
    scene.expect(button("Later")).toBeAbsent();
  })
);

it.effect("an accepted card is one receipt line with no question left", () =>
  Effect.gen(function* accepted() {
    const host = yield* openHost;
    yield* host.send(submit(answer("approve")));
    yield* host.submits.settle(Effect.succeed(admitted()));
    const scene = yield* render(host);

    scene
      .expect(status)
      .toHaveText("Approved · Send to #general · Sent 4:00 PM");
    scene.expect(heading).toBeAbsent();
    scene.expect(options).toBeAbsent();
    scene.expect(HtmlLocator.role("button")).toBeAbsent();
    expect(Locator.textOf(scene.root)).not.toContain(decision.why);
  })
);

it.effect("only an owner's record reads as recorded", () =>
  Effect.gen(function* recorded() {
    const host = yield* openHost;
    yield* host.send(observed(answered("decline")));
    const scene = yield* render(host);

    scene
      .expect(status)
      .toHaveText("Declined · Send to #general · Recorded 4:00 PM");
  })
);

it.effect("undo shows only while its window is open", () =>
  Effect.gen(function* undo() {
    const host = yield* openHost;
    yield* host.send(submit(answer("approve")));
    yield* host.submits.settle(Effect.succeed(admitted(5000)));
    const scene = yield* render(host);
    scene
      .click(button("Undo"))
      .expectExact(sends({ type: "UNDO" }))
      .resolve(...delivered);

    yield* host.send({ type: "UNDO" });
    const undoing = yield* render(host);
    undoing
      .expect(status)
      .toHaveText("Approved · Send to #general · Sent 4:00 PM · Undoing…");
    undoing.expect(button("Undo")).toBeAbsent();

    const expired = yield* openHost;
    yield* expired.send(submit(answer("approve")));
    yield* expired.submits.settle(Effect.succeed(admitted(5000)));
    yield* expired.advance(5000);
    (yield* render(expired)).expect(button("Undo")).toBeAbsent();
  })
);

it.effect("a deferred card says until when and can be answered now", () =>
  Effect.gen(function* deferred() {
    const host = yield* openHost;
    yield* host.send(submit(later));
    yield* host.submits.settle(
      Effect.succeed(
        SubmitReceipt.cases.Deferred.make({
          revision: 0,
          until: 17 * 60 * 60 * 1000,
        })
      )
    );
    const scene = yield* render(host);

    scene.expect(status).toHaveText("Later, until 9:00 AM · Send to #general");
    scene.expect(options).toBeAbsent();
    scene
      .click(button("Answer now"))
      .expectExact(sends({ type: "REOPEN" }))
      .resolve(...delivered);
  })
);

it.effect("a drafted card keeps its options live and can go back", () =>
  Effect.gen(function* edited() {
    const host = yield* openHost;
    yield* host.send(submit(edit));
    yield* host.submits.settle(Effect.succeed(drafted));
    const scene = yield* render(host);

    scene.expect(status).toHaveText("Draft in composer");
    scene.expect(button("Decline")).toBeDisabled(false);
    scene
      .click(button("Back"))
      .expectExact(sends({ type: "REOPEN" }))
      .resolve(...delivered);
  })
);

it.effect("a send that never left says so and offers another try", () =>
  Effect.gen(function* notSent() {
    const host = yield* openHost;
    yield* host.send(submit(answer("approve")));
    yield* host.submits.settle(Effect.fail(offline));
    const scene = yield* render(host);

    scene.expect(alert).toHaveText("Not sent. You're offline.");
    scene.expect(button("Check again")).toBeAbsent();
    scene
      .click(button("Try again"))
      .expectExact(sends({ type: "RETRY" }))
      .resolve(...delivered);

    const refused = yield* openHost;
    yield* refused.send(submit(answer("approve")));
    yield* refused.submits.settle(
      Effect.fail(new DecisionRefused({ reason: "content-changed" }))
    );
    const refusal = yield* render(refused);

    refusal
      .expect(alert)
      .toHaveText("Not sent. The question changed since you opened it.");
    refusal.expect(button("Try again")).toBeAbsent();
  })
);

it.effect("an unknown send offers a check and retries only when safe", () =>
  Effect.gen(function* unconfirmed() {
    const host = yield* openHost;
    yield* host.send(submit(answer("approve")));
    yield* host.submits.settle(Effect.fail(unknown));
    const scene = yield* render(host);

    scene
      .expect(alert)
      .toHaveText("Couldn't confirm it sent. No reply came back in time.");
    scene.expect(button("Try again")).toBeAbsent();
    scene
      .click(button("Check again"))
      .expectExact(sends({ type: "CHECK" }))
      .resolve(...delivered);

    yield* host.send({ type: "CHECK" });
    const checking = yield* render(host);
    checking.expect(status).toHaveText("Checking…");
    checking.expect(HtmlLocator.role("button")).toBeAbsent();

    const safe = yield* openScriptedHost({
      decision,
      policy: replaySafePolicy,
    });

    yield* safe.send(submit(answer("approve")));
    yield* safe.submits.settle(Effect.fail(unknown));
    (yield* render(safe)).expect(button("Try again")).toExist();
  })
);

it.effect("a draft after an unknown send cannot answer a second time", () =>
  Effect.gen(function* draftAfterUnknown() {
    const host = yield* openHost;
    yield* host.send(submit(answer("approve")));
    yield* host.submits.settle(Effect.fail(unknown));
    yield* host.send(submit(edit));
    yield* host.submits.settle(Effect.succeed(drafted));
    const scene = yield* render(host);

    scene.expect(button("Approve · Recommended")).toBeDisabled();
    scene.expect(button("Decline")).toBeDisabled();
    scene.expect(button("Later")).toBeAbsent();
  })
);

it.effect("a closed card keeps the person's own answer", () =>
  Effect.gen(function* closed() {
    const host = yield* openHost;
    yield* host.send(submit(answer("approve")));
    yield* host.submits.settle(Effect.succeed(admitted()));
    yield* host.send(
      observed(
        DecisionRecord.cases.Closed.make({ reason: "resolved", revision: 0 })
      )
    );
    const scene = yield* render(host);

    scene
      .expect(status)
      .toHaveText(
        "Closed elsewhere · Send to #general · You answered: Approved"
      );

    const replaced = yield* openHost;
    yield* replaced.send(
      observed(
        DecisionRecord.cases.Closed.make({ reason: "replaced", revision: 0 })
      )
    );
    (yield* render(replaced))
      .expect(status)
      .toHaveText("Replaced · Send to #general");
  })
);

it.effect("a question with several parts sends once every part is picked", () =>
  Effect.gen(function* survey() {
    const host = yield* openScriptedHost({ decision: surveyDecision, policy });
    const scene = yield* render(host);
    const send = button("Send answer");

    scene.expect(send).toBeDisabled();
    scene.click(button("Decline")).expect(send).toBeDisabled();
    scene.click(button("Testers")).click(button("Keep"));
    scene.expect(button("Testers")).toHaveAttribute("aria-pressed", "true");
    scene.expect(button("Everyone")).toHaveAttribute("aria-pressed", "false");

    const intent = DecisionIntent.cases.Answer.make({
      rows: { "first-item": "keep" },
      values: { audience: "testers", verdict: "decline" },
    });

    scene
      .click(send)
      .expectExact(sends(submit(intent)))
      .resolve(...delivered);

    yield* host.send(submit(intent));
    yield* host.submits.settle(Effect.succeed(admitted()));
    (yield* render(host))
      .expect(status)
      .toHaveText(
        "Declined, Testers, 1 of 1 rows · Send to #general · Sent 4:00 PM"
      );
  })
);

const badge = Locator.attr("class", /decision-badge/u);

const working = (
  progress: typeof DecisionProgress.Type
): typeof DecisionEvent.Type =>
  observed(
    DecisionRecord.cases.Answered.make({ ...answered("approve"), progress })
  );

it.effect("the badge follows the work until it is done", () =>
  Effect.gen(function* liveStatus() {
    const host = yield* openHost;

    const expectBadge = Effect.fnUntraced(function* expectBadge(
      label: string,
      tone: string
    ) {
      const scene = yield* render(host);
      scene.expect(badge).toHaveText(label);
      scene.expect(badge).toHaveAttribute("class", new RegExp(tone, "u"));

      return scene;
    });

    yield* expectBadge("Needs approval", "attention");
    yield* host.send(submit(answer("approve")));
    yield* expectBadge("Sending…", "active");
    yield* host.submits.settle(Effect.succeed(admitted()));
    yield* expectBadge("Sent", "settled");
    yield* host.send(working({ sequence: 1, stage: "queued" }));
    yield* expectBadge("Queued", "active");

    yield* host.send(
      working({
        sequence: 2,
        stage: "in_progress",
        steps: [
          { key: "draft", label: "Drafted", stage: "done" },
          { key: "post", label: "Posting the message", stage: "running" },
        ],
      })
    );
    const running = yield* expectBadge("In progress", "active");
    running
      .expect(status)
      .toHaveText(
        "Approved · Send to #general · Recorded 4:00 PM · Posting the message (2 of 2)"
      );
    running.expect(Locator.tag("li")).toHaveCount(2);

    yield* host.send(
      working({
        sequence: 3,
        stage: "completed",
        steps: [
          { key: "draft", label: "Drafted", stage: "done" },
          { key: "post", label: "Posting the message", stage: "done" },
        ],
      })
    );
    const done = yield* expectBadge("Done", "settled");
    done
      .expect(status)
      .toHaveText("Approved · Send to #general · Recorded 4:00 PM · Done");
    done.expect(Locator.tag("details")).toHaveAttribute("open", false);
    done.expect(HtmlLocator.role("button")).toBeAbsent();
    expect(Locator.textOf(done.root)).not.toContain("Needs approval");
  })
);

it.effect("work that fails after approval says it did not finish", () =>
  Effect.gen(function* failedWork() {
    const host = yield* openHost;
    yield* host.send(working({ sequence: 1, stage: "failed" }));
    const scene = yield* render(host);

    scene.expect(badge).toHaveText("Didn't finish");
    scene.expect(alert).toBeAbsent();
  })
);

it.effect("a question asks for an answer, not an approval", () =>
  Effect.gen(function* question() {
    const host = yield* openScriptedHost({
      decision: { ...decision, kind: "question" },
      policy,
    });

    (yield* render(host)).expect(badge).toHaveText("Needs an answer");
  })
);

it.layer(TestHost.layer())("a mounted card", (test) => {
  test.effect("settles, undoes and reopens through its own actor", () =>
    Effect.gen(function* mounted() {
      const owner = yield* makeMemoryDecisionHost(decision, {
        undoForMs: 5000,
      });

      const card = DecisionCard.pipe(
        Component.provide(
          SendDecisionEvent.layer.pipe(
            Layer.provideMerge(DecisionActor.layer({ decision, policy })),
            Layer.provide(owner.layer)
          )
        )
      );

      const host = yield* openHost;

      const play = yield* HtmlPlay.make(card, {
        timeZone: "UTC",
        view: host.view(),
      });

      yield* play.click(button("Approve · Recommended"));
      yield* play
        .expect(status)
        .toHaveText("Approved · Send to #general · Recorded 12:00 AM");
      yield* play.expect(options).toBeAbsent();
      expect(yield* owner.record).toMatchObject({ intent: answer("approve") });

      yield* owner.publish(
        DecisionRecord.cases.Answered.make({
          ...answered("approve", 0, 5000),
          progress: { sequence: 1, stage: "queued" },
        })
      );
      yield* play.expect(badge).toHaveText("Queued");

      yield* play.click(button("Undo"));
      yield* play.expect(heading).toHaveText(decision.title);
      yield* play.expect(options).toHaveCount(2);
      expect(yield* owner.record).toMatchObject({ revision: 1 });

      yield* owner.publish(
        DecisionRecord.cases.Answered.make({
          ...answered("approve", 1),
          progress: { sequence: 2, stage: "completed" },
        })
      );
      yield* play.expect(badge).toHaveText("Done");
      yield* play.expect(options).toBeAbsent();
    })
  );
});
